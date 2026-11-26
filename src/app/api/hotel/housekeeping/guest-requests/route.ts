import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { appendGuestRequestEvent, computeExpectedCompletedIso } from "@/lib/hms/guest-services";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema } from "@/lib/hms/housekeeping-offline";

const PostSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  roomCode: z.string().min(1).max(20),
  requestType: z.string().trim().min(1, "Say what the guest asked for.").max(120),
  details: z.string().max(500).optional(),
});

/**
 * Housekeeping logs something a guest asked for while cleaning ("extra towels"). It lands in the Guest
 * services list as a Housekeeping request for the room's current stay. Queueable: the row's id comes
 * from the action's ref, so a second send can't create a second request.
 */
export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canClean) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "hk-guest-request-log",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const { data: unit } = await auth.service
          .schema("hotel")
          .from("room_units")
          .select("id,room_code")
          .eq("tenant_id", auth.tenant.id)
          .eq("room_code", body.roomCode.trim())
          .maybeSingle();
        if (!unit) return { error: "Room not found.", status: 404 };

        const { data: stay } = await auth.service
          .schema("hotel")
          .from("reservations")
          .select("id,vip_flag")
          .eq("tenant_id", auth.tenant.id)
          .eq("room_unit_id", unit.id)
          .eq("status", "checked_in")
          .order("checked_in_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        // Nobody is in the room any more (left while the action waited): a person decides.
        if (!stay) {
          return { conflict: `Room ${unit.room_code} has no guest in it now, so the request was not logged. Tell the front desk if it still matters.` };
        }

        const offlineIso = ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt.toISOString() : null;
        const createdAt = offlineIso ?? new Date().toISOString();
        const { error } = await auth.service
          .schema("hotel")
          .from("guest_requests")
          .insert({
            id: ctx.entityId,
            tenant_id: auth.tenant.id,
            reservation_id: stay.id,
            room_unit_id: unit.id,
            request_type: body.requestType,
            service_category: "housekeeping",
            details: body.details ?? null,
            department: "housekeeping",
            status: "assigned",
            priority: "normal",
            billable: false,
            is_vip_snapshot: Boolean((stay as { vip_flag?: boolean }).vip_flag),
            expected_completed_at: computeExpectedCompletedIso(createdAt, "housekeeping"),
            assigned_at: createdAt,
            created_by: auth.user.id,
            ...(offlineIso ? { created_at: offlineIso, offline_at: offlineIso } : {}),
          });
        if (error && (error as { code?: string }).code === "23505") return { duplicate: true };
        if (error) return { error: "Could not log the request.", status: 500 };

        await appendGuestRequestEvent(auth.service, {
          tenantId: auth.tenant.id,
          guestRequestId: ctx.entityId,
          action: "created",
          payload: { requestType: body.requestType, source: "housekeeping", offline: ctx.tookOffline },
          actorUserId: auth.user.id,
        });
        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "guest_service_request_created",
          entityType: "guest_request",
          entityId: ctx.entityId,
          after: { source: "housekeeping", room_code: unit.room_code },
        });
        return { ok: true, entityType: "guest_request", entityId: ctx.entityId };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping guest-requests POST]", e);
    return NextResponse.json({ error: "Failed to log the request." }, { status: 500 });
  }
}
