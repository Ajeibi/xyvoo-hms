import type { SupabaseClient } from "@supabase/supabase-js";
import { createWorkOrder, type Actor } from "@/lib/hms/maintenance-orders";
import { appendGuestRequestEvent, isMaintenanceGuestRequest, isTerminalStatus } from "@/lib/hms/guest-services";
import type { WoPriority } from "@/lib/hms/maintenance-shared";

/* eslint-disable @typescript-eslint/no-explicit-any */

export type SendToMaintenanceResult = {
  error: string | null;
  workOrderId: string | null;
  woNumber: string | null;
  /** The request was already linked, or an order for it already existed. */
  existing: boolean;
};

const PRIORITY: Record<string, WoPriority> = { low: "low", normal: "normal", high: "high", vip: "high", urgent: "urgent" };

function primaryGuestName(embeds: any[] | null | undefined): string | null {
  const primary = embeds?.find((e) => e.is_primary) ?? embeds?.[0];
  const g = Array.isArray(primary?.guests) ? primary.guests[0] : primary?.guests;
  const name = `${g?.first_name ?? ""} ${g?.last_name ?? ""}`.trim();
  return name || null;
}

/**
 * MX-4: turns a guest repair request into a Maintenance work order (`source: "guest"`,
 * `externalRef` = the request id, so a second call returns the same order), stores the
 * order on the request, and moves the request's due time to the order's target: one clock.
 */
export async function sendGuestRequestToMaintenance(
  service: SupabaseClient,
  tenantId: string,
  requestId: string,
  actor: Actor,
): Promise<SendToMaintenanceResult> {
  const fail = (error: string): SendToMaintenanceResult => ({ error, workOrderId: null, woNumber: null, existing: false });

  const { data: req, error: reqErr } = await service
    .schema("hotel")
    .from("guest_requests")
    .select("id,reservation_id,room_unit_id,request_type,service_category,details,notes,department,status,priority,work_order_id")
    .eq("tenant_id", tenantId)
    .eq("id", requestId)
    .maybeSingle();
  if (reqErr?.code === "42703") return fail("Run the guest request work orders migration first.");
  if (reqErr || !req) return fail("Guest request not found.");

  if (req.work_order_id) {
    const { data: wo } = await service.schema("hotel").from("maintenance_work_orders").select("id,wo_number").eq("tenant_id", tenantId).eq("id", req.work_order_id).maybeSingle();
    return { error: null, workOrderId: req.work_order_id as string, woNumber: (wo?.wo_number as string) ?? null, existing: true };
  }
  if (!isMaintenanceGuestRequest({ department: req.department as string, serviceCategory: req.service_category as string })) {
    return fail("Only repair requests for Maintenance become work orders.");
  }
  if (isTerminalStatus(req.status as string)) return fail("This request is already closed.");

  const { data: stay } = await service
    .schema("hotel")
    .from("reservations")
    .select("room_unit_id,reservation_guests(is_primary,guests(first_name,last_name))")
    .eq("tenant_id", tenantId)
    .eq("id", req.reservation_id as string)
    .maybeSingle();
  const roomUnitId = (req.room_unit_id as string | null) ?? ((stay as any)?.room_unit_id as string | null) ?? null;
  if (!roomUnitId) return fail("This request has no room, so Maintenance can't be sent to it.");
  const guestName = primaryGuestName((stay as any)?.reservation_guests);

  const details = ((req.details as string | null) ?? (req.notes as string | null))?.trim() || null;
  const created = await createWorkOrder(service, {
    tenantId,
    title: String(req.request_type).slice(0, 200),
    description: [details, `Reported by the guest${guestName ? ` (${guestName})` : ""} through the front desk.`].filter(Boolean).join("\n"),
    priority: PRIORITY[req.priority as string] ?? "normal",
    source: "guest",
    roomUnitId,
    reportedByName: guestName ?? "Guest",
    externalRef: requestId,
    actor,
  });
  if (created.error || !created.workOrder) return fail(created.error ?? "Could not raise the work order.");
  const wo = created.workOrder;

  const { error: linkErr } = await service
    .schema("hotel")
    .from("guest_requests")
    .update({
      work_order_id: wo.id,
      // The order's target replaces the request's own 30-minute target: one clock, not two.
      ...(wo.slaDueAt ? { expected_completed_at: wo.slaDueAt } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("tenant_id", tenantId)
    .eq("id", requestId);
  if (linkErr) return { error: `Work order ${wo.woNumber} was raised but could not be linked: ${linkErr.message}`, workOrderId: wo.id, woNumber: wo.woNumber, existing: Boolean(created.existing) };

  await appendGuestRequestEvent(service, {
    tenantId,
    guestRequestId: requestId,
    action: "sent_to_maintenance",
    payload: { workOrderId: wo.id, woNumber: wo.woNumber },
    actorUserId: actor.userId,
  });
  return { error: null, workOrderId: wo.id, woNumber: wo.woNumber, existing: Boolean(created.existing) };
}
