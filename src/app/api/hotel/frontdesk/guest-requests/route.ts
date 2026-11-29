import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { FRONT_DESK_GUEST_SECTIONS } from "@/lib/hms/department-access";
import { getGuestServicesCapabilities } from "@/lib/hms/guest-services-rbac";
import { writeAuditLog, emitNotification } from "@/lib/hms/front-desk-ops";
import {
  appendGuestRequestEvent,
  computeExpectedCompletedIso,
  GUEST_REQUEST_DEPARTMENTS,
  GUEST_REQUEST_PRIORITIES,
  isMaintenanceGuestRequest,
} from "@/lib/hms/guest-services";
import { sendGuestRequestToMaintenance } from "@/lib/hms/guest-request-work-orders";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { RC_MAX_ACTION_AGE_HOURS, rcMetaSchema, stayConflictMessage } from "@/lib/hms/reception-offline";

const PostBody = rcMetaSchema.extend({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  serviceCategory: z.string().min(1).max(60),
  requestType: z.string().trim().min(1, "Say what the guest asked for.").max(120),
  details: z.string().max(2000).optional(),
  department: z.enum(GUEST_REQUEST_DEPARTMENTS),
  priority: z.enum(GUEST_REQUEST_PRIORITIES).optional(),
});

/**
 * Reception logs a guest request or a housekeeping request. Built for the offline desk (plan section 7):
 * queueable, so it carries a clientRef (a second send never makes a second request), is refused when older
 * than 12 hours, stamps offline_at beside the server time and leaves an `offline_action_synced` audit line.
 * It only logs a request. It never touches a room, a bill or a reservation.
 */
export async function POST(req: Request) {
  try {
    const body = PostBody.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, FRONT_DESK_GUEST_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getGuestServicesCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canCreate) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "rc-guest-request",
      meta: body,
      maxAgeHours: RC_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const { data: stay } = await auth.service
          .schema("hotel")
          .from("reservations")
          .select("id,status,room_unit_id,vip_flag,confirmation_code")
          .eq("tenant_id", auth.tenant.id)
          .eq("id", body.reservationId)
          .maybeSingle();
        // Made on a device: if the booking has moved on (left, cancelled) a person decides, nothing is applied.
        if (body.clientRef) {
          const conflict = stayConflictMessage(stay as { status: string } | null, "request");
          if (conflict) return { conflict };
        }
        if (!stay) return { error: "Reservation not found.", status: 404 };

        const priority = body.priority ?? "normal";
        const offlineIso = ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt.toISOString() : null;
        const createdAt = offlineIso ?? new Date().toISOString();
        const routed = body.department !== "front_desk";
        const { error } = await auth.service
          .schema("hotel")
          .from("guest_requests")
          .insert({
            id: ctx.entityId,
            tenant_id: auth.tenant.id,
            reservation_id: body.reservationId,
            room_unit_id: (stay as { room_unit_id: string | null }).room_unit_id ?? null,
            request_type: body.requestType,
            service_category: body.serviceCategory,
            details: body.details ?? null,
            department: body.department,
            status: routed ? "assigned" : "pending",
            priority,
            billable: false,
            is_vip_snapshot: Boolean((stay as { vip_flag?: boolean }).vip_flag),
            expected_completed_at: computeExpectedCompletedIso(createdAt, body.department),
            assigned_at: routed ? createdAt : null,
            created_by: auth.user.id,
            ...(offlineIso ? { created_at: offlineIso, offline_at: offlineIso } : {}),
          });
        // Same ref sent twice (two tabs, a retry): the second hits the primary key and is a duplicate.
        if (error && (error as { code?: string }).code === "23505") return { duplicate: true };
        if (error) return { error: "Could not log the request.", status: 500 };

        await appendGuestRequestEvent(auth.service, {
          tenantId: auth.tenant.id,
          guestRequestId: ctx.entityId,
          action: "created",
          payload: { requestType: body.requestType, serviceCategory: body.serviceCategory, source: "reception", offline: ctx.tookOffline },
          actorUserId: auth.user.id,
        });
        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "guest_service_request_created",
          entityType: "guest_request",
          entityId: ctx.entityId,
          after: { reservation_id: body.reservationId, request_type: body.requestType, offline: ctx.tookOffline },
        });
        const vip = Boolean((stay as { vip_flag?: boolean }).vip_flag) || priority === "vip";
        await emitNotification({
          tenantId: auth.tenant.id,
          type: "guest_service_request",
          title: vip ? "VIP guest service request" : "New guest service request",
          body: `${body.requestType} — ${body.serviceCategory.replace(/_/g, " ")}`,
          severity: vip || priority === "urgent" ? "warning" : "info",
          entityType: "guest_request",
          entityId: ctx.entityId,
          department: body.department,
        });
        // MX-4: a repair goes to Maintenance as a work order. If that fails the request still stands.
        const roomUnitId = (stay as { room_unit_id: string | null }).room_unit_id ?? null;
        if (isMaintenanceGuestRequest({ department: body.department, serviceCategory: body.serviceCategory }) && roomUnitId) {
          const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
          const name = (typeof meta.full_name === "string" && meta.full_name) || auth.user.email || null;
          const sent = await sendGuestRequestToMaintenance(auth.service, auth.tenant.id, ctx.entityId, { userId: auth.user.id, name });
          if (sent.error) console.error("[frontdesk guest-requests POST] work order not raised", ctx.entityId, sent.error);
        }
        return { ok: true, entityType: "guest_request", entityId: ctx.entityId };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    console.error("[frontdesk guest-requests POST]", e);
    return NextResponse.json({ error: "Failed to log the request." }, { status: 500 });
  }
}
