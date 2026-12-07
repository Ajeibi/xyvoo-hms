import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { appendGuestRequestEvent, canTransitionStatus } from "@/lib/hms/guest-services";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { runOfflineAction } from "@/lib/hms/offline-contract";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema } from "@/lib/hms/housekeeping-offline";

const BodySchema = hkMetaSchema.extend({ slug: z.string().min(1) });

/**
 * HK-11: completing a guest-request checklist item on a Housekeeping task marks the
 * corresponding `hotel.guest_requests` row `completed`, reusing Front Desk's existing
 * status lifecycle rather than a parallel Housekeeping-owned "done" flag.
 * Offline-first (plan section 6): a request someone else already closed is "overtaken": nothing is applied and
 * the answer says so (info only). A request that can no longer be completed is refused.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canClean) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const { data: request } = await auth.service
      .schema("hotel")
      .from("guest_requests")
      .select("id,status,department")
      .eq("tenant_id", auth.tenant.id)
      .eq("id", id)
      .maybeSingle();

    if (!request) return NextResponse.json({ error: "Request not found." }, { status: 404 });
    if (request.department !== "housekeeping") {
      return NextResponse.json({ error: "This request does not belong to Housekeeping." }, { status: 403 });
    }

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "hk-guest-request-done",
      endpoint: "/api/hotel/housekeeping/guest-requests/[id]/complete",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const status = request.status as string;
        if (status === "completed" || status === "cancelled") {
          return {
            adjusted: `This guest request was already ${status === "completed" ? "marked done" : "cancelled"}, so nothing more was needed.`,
            entityType: "guest_request",
            entityId: id,
            result: { overtaken: true },
          };
        }
        const canCompleteDirectly = canTransitionStatus(status, "completed");
        /** "pending"/"assigned" can't jump straight to "completed" in the status machine — bridge
         * through "in_progress" first so a single "Mark done" click always works regardless of
         * where Front Desk left the request, instead of forcing staff to click through each step. */
        if (!canCompleteDirectly && !canTransitionStatus(status, "in_progress")) {
          return { refused: `This guest request is now ${status}, so it can't be marked done.`, code: "conflict", status: 409 };
        }

        const nowIso = new Date().toISOString();
        if (!canCompleteDirectly) {
          await auth.service.schema("hotel").from("guest_requests").update({ status: "in_progress", updated_at: nowIso }).eq("id", id);
        }
        await auth.service
          .schema("hotel")
          .from("guest_requests")
          .update({
            status: "completed",
            completed_at: ctx.offlineAt ? ctx.offlineAt.toISOString() : nowIso,
            updated_at: nowIso,
          })
          .eq("id", id);

        await appendGuestRequestEvent(auth.service, {
          tenantId: auth.tenant.id,
          guestRequestId: id,
          action: "completed",
          payload: { source: "housekeeping_task", offline: ctx.tookOffline },
          actorUserId: auth.user.id,
        });

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "guest_service_request_completed",
          entityType: "guest_request",
          entityId: id,
        });
        return { ok: true, entityType: "guest_request", entityId: id };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping guest-request complete]", e);
    return NextResponse.json({ error: "Failed to update request." }, { status: 500 });
  }
}
