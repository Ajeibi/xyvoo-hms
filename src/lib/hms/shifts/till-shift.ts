import type { SupabaseClient } from "@supabase/supabase-js";
import { endDutyShift, getOpenDutyShift, mapDuty, startDutyShift, tillSessionOpen } from "@/lib/hms/shifts/duty";
import { loadShiftSettings, NO_OPEN_SHIFT } from "@/lib/hms/shifts/money-shift";

/*
 * F&B tills and the duty shift (staff shifts plan, Phase 3, decision 7). A till stays one per outlet. Opening a till
 * starts the person's shift with it (or gives it to the shift they are already on); counting and closing it ends the
 * shift of whoever held it. Changing hands mid-day is a count-and-handover: the outgoing person closes with a count,
 * the next opens with that count as their float.
 *
 * Two tills: an F&B outlet's (fb_cash_sessions, department "fb") and a point of sale's (outlet_shifts, "outlet").
 */

export type TillKind = "fb" | "outlet";

const table = (service: SupabaseClient) => service.schema("hotel").from("staff_shifts");

export const NO_SHIFT_FOR_CASH = "Start your shift before taking cash. Use Start my shift at the top of the screen, or open the till.";

/** Called when a till opens. Best effort: the till is never refused because of the shift. */
export async function linkTillOpened(
  service: SupabaseClient,
  p: { tenantId: string; userId: string; userName: string; kind: TillKind; outletId: string; tillSessionId: string },
) {
  try {
    const open = await getOpenDutyShift(service, p.tenantId, p.userId);
    if (open) {
      // A drawer shift (front desk, cashier) keeps its own money; it doesn't also take a till.
      if (open.cashSessionId) return;
      if (open.tillSessionId && (await tillSessionOpen(service, p.tenantId, open))) return;
      await table(service).update({ till_session_id: p.tillSessionId, outlet_id: p.outletId, department: p.kind }).eq("id", open.id).is("ended_at", null);
      return;
    }
    await startDutyShift(service, { tenantId: p.tenantId, userId: p.userId, userName: p.userName, department: p.kind, outletId: p.outletId, tillSessionId: p.tillSessionId });
  } catch (e) {
    console.warn("[shifts] could not link the till to a duty shift", e);
  }
}

/** Called when a till is counted and closed: the shift holding it ends, with the close note as the handover. */
export async function linkTillClosed(service: SupabaseClient, p: { tenantId: string; tillSessionId: string; by: { userId: string; name: string }; note?: string | null }) {
  try {
    const { data } = await table(service).select("*").eq("tenant_id", p.tenantId).eq("till_session_id", p.tillSessionId).is("ended_at", null);
    for (const row of data ?? []) {
      await endDutyShift(service, { tenantId: p.tenantId, shift: mapDuty(row as Record<string, unknown>), by: p.by, note: p.note, drawerClosed: true });
    }
  } catch (e) {
    console.warn("[shifts] could not end the duty shift with its till", e);
  }
}

/** The id of the person's open shift, to stamp on what they do; null when they have none. */
export async function openShiftId(service: SupabaseClient, tenantId: string, userId: string): Promise<string | null> {
  try {
    return (await getOpenDutyShift(service, tenantId, userId))?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Cash at an F&B outlet needs the person's open shift (any department: a cashier covering the bar is on their own
 * shift). Not asked when the hotel has switched F&B shifts off.
 */
export async function requireShiftForCash(
  service: SupabaseClient,
  tenantId: string,
  userId: string,
): Promise<{ ok: true; shiftId: string | null } | { ok: false; status: 409; code: typeof NO_OPEN_SHIFT; error: string }> {
  const settings = await loadShiftSettings(service, tenantId);
  const shiftId = await openShiftId(service, tenantId, userId);
  if (shiftId) return { ok: true, shiftId };
  if (settings.departmentModes.fb === "off") return { ok: true, shiftId: null };
  return { ok: false, status: 409, code: NO_OPEN_SHIFT, error: NO_SHIFT_FOR_CASH };
}

/**
 * A sale at a point of sale: the seller's open shift, or one started for them at this outlet (the till is already
 * open, so they are working it). Point-of-sale logins have no department menu to start a shift from.
 */
export async function shiftForOutletSale(service: SupabaseClient, p: { tenantId: string; userId: string; userName: string; outletId: string }): Promise<string | null> {
  const id = await openShiftId(service, p.tenantId, p.userId);
  if (id) return id;
  try {
    const started = await startDutyShift(service, { tenantId: p.tenantId, userId: p.userId, userName: p.userName, department: "outlet", outletId: p.outletId });
    return started.ok ? started.shift.id : null;
  } catch {
    return null;
  }
}

/** Puts a shift id on a row someone just made (best effort, so screens work before the Phase 3 migration). */
export async function stampShift(service: SupabaseClient, tableName: "fb_orders" | "fb_order_payments" | "outlet_sales", tenantId: string, id: string, shiftId: string | null) {
  if (!shiftId) return;
  const { error } = await service.schema("hotel").from(tableName).update({ staff_shift_id: shiftId }).eq("tenant_id", tenantId).eq("id", id).is("staff_shift_id", null);
  if (error && !/staff_shift_id/.test(error.message)) console.warn(`[shifts] could not stamp ${tableName}`, error.message);
}

/** A kitchen bump: the dish marked ready carries the cook's open shift (if they are on one). Best effort. */
export async function stampReadyShift(service: SupabaseClient, tenantId: string, itemId: string, userId: string) {
  const shiftId = await openShiftId(service, tenantId, userId);
  if (!shiftId) return;
  const { error } = await service.schema("hotel").from("fb_order_items").update({ ready_shift_id: shiftId }).eq("tenant_id", tenantId).eq("id", itemId).is("ready_shift_id", null);
  if (error && !/ready_shift_id/.test(error.message)) console.warn("[shifts] could not stamp the kitchen bump", error.message);
}

export type TillShiftRow = {
  id: string;
  userName: string | null;
  outletId: string | null;
  startedAt: string;
  endedAt: string | null;
  endKind: string | null;
  tillSessionId: string | null;
  handoverNote: string | null;
  orders: number;
  payments: number;
  /** Cash taken on the shift (managers only; staff count blind). */
  cashTaken: number | null;
};

/** Recent F&B shifts with their till, orders and payments, newest first (for the F&B cash-up). */
export async function loadFbShifts(service: SupabaseClient, tenantId: string, opts: { outletIds?: string[] | null; withMoney: boolean; limit?: number }): Promise<TillShiftRow[]> {
  let q = table(service).select("*").eq("tenant_id", tenantId).eq("department", "fb").order("started_at", { ascending: false }).limit(opts.limit ?? 30);
  if (opts.outletIds) q = q.in("outlet_id", opts.outletIds.length ? opts.outletIds : ["00000000-0000-0000-0000-000000000000"]);
  const { data, error } = await q;
  if (error || !data?.length) return [];
  const ids = data.map((r) => r.id as string);
  const [orders, payments] = await Promise.all([
    service.schema("hotel").from("fb_orders").select("staff_shift_id").eq("tenant_id", tenantId).in("staff_shift_id", ids).limit(20000),
    service.schema("hotel").from("fb_order_payments").select("staff_shift_id, method, amount, tip_amount").eq("tenant_id", tenantId).in("staff_shift_id", ids).limit(20000),
  ]);
  return data.map((r) => {
    const id = r.id as string;
    const mine = (payments.data ?? []).filter((p) => p.staff_shift_id === id);
    const cash = mine.filter((p) => p.method === "cash").reduce((t, p) => t + (Number(p.amount) || 0) + (Number(p.tip_amount) || 0), 0);
    return {
      id,
      userName: (r.user_name as string | null) ?? null,
      outletId: (r.outlet_id as string | null) ?? null,
      startedAt: r.started_at as string,
      endedAt: (r.ended_at as string | null) ?? null,
      endKind: (r.end_kind as string | null) ?? null,
      tillSessionId: (r.till_session_id as string | null) ?? null,
      handoverNote: (r.handover_note as string | null) ?? null,
      orders: (orders.data ?? []).filter((o) => o.staff_shift_id === id).length,
      payments: mine.length,
      cashTaken: opts.withMoney ? Math.round(cash * 100) / 100 : null,
    };
  });
}
