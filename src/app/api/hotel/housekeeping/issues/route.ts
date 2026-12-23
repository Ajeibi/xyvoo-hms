import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHotelTimeZone, hotelDateTime } from "@/lib/hms/business-date";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { addEvent, createWorkOrder } from "@/lib/hms/maintenance-orders";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema, hkPhotosSchema, storeHousekeepingPhotos } from "@/lib/hms/housekeeping-offline";

const PostSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  roomCode: z.string().min(1).max(20),
  title: z.string().trim().min(1, "Say what is wrong in a few words.").max(200),
  details: z.string().max(1000).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  photos: hkPhotosSchema,
});

/**
 * Housekeeping reports a fault in a room (a leak, a broken lamp). It becomes a Maintenance work order
 * with source "housekeeping". Queueable: the action's ref is the work order's external reference, so a
 * second send returns the same order.
 */
export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canAccess) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "hk-report-issue",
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

        const stored = await storeHousekeepingPhotos(auth.service, auth.tenant.id, ctx.entityId, body.photos);
        if ("error" in stored) return { error: stored.error };

        const when =
          ctx.tookOffline && ctx.offlineAt ? ` (noticed ${hotelDateTime(ctx.offlineAt, await getHotelTimeZone(auth.service, auth.tenant.id))}, sent later)` : "";
        const description = [body.details?.trim() || null, `Reported by Housekeeping from room ${unit.room_code}${when}.`]
          .filter(Boolean)
          .join("\n");

        const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
        const name = (typeof meta.full_name === "string" && meta.full_name) || auth.user.email || null;
        const actor = { userId: auth.user.id, name };
        const created = await createWorkOrder(auth.service, {
          tenantId: auth.tenant.id,
          title: body.title,
          description,
          priority: body.priority ?? "normal",
          source: "housekeeping",
          roomUnitId: unit.id as string,
          externalRef: body.clientRef ?? null,
          actor,
        });
        if (created.error || !created.workOrder) return { error: created.error ?? "Could not report the issue.", status: 400 };
        if (created.existing) return { duplicate: true, result: { id: created.workOrder.id } };
        // Photos go on the order's activity as a photo event, so they show in its photo strip.
        if (stored.urls.length) {
          await addEvent(auth.service, auth.tenant.id, created.workOrder.id, "photo", "Photo added", actor, { photos: stored.urls });
        }
        return { ok: true, entityType: "maintenance_work_order", entityId: created.workOrder.id };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping issues POST]", e);
    return NextResponse.json({ error: "Failed to report the issue." }, { status: 500 });
  }
}
