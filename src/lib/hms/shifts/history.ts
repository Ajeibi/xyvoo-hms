import type { SupabaseClient } from "@supabase/supabase-js";
import { hoursBetween } from "@/lib/hms/shifts/departments";
import { mapDuty, shiftLabel, type DutyShift } from "@/lib/hms/shifts/duty";

/*
 * Shift history for managers: each shift with its hours, what was done on it (the actions that carry the shift id)
 * and, for a drawer or till, the money: float, what it should have held, what was counted, the variance.
 */

export type ShiftActions = {
  checkIns: number;
  checkOuts: number;
  /** Folio payments into the shift's drawer. */
  payments: number;
  fbOrders: number;
  fbPayments: number;
  posSales: number;
  kitchenBumps: number;
  stockMoves: number;
};

export type ShiftMoney = { kind: "drawer" | "till" | "pos"; float: number; expected: number | null; counted: number | null; variance: number | null; open: boolean };

export type ShiftHistoryRow = DutyShift & { label: string; hours: number | null; actions: ShiftActions; money: ShiftMoney | null };

export type PersonTotal = { userId: string; userName: string; shifts: number; hours: number; actions: number; variance: number; autoClosed: number };

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v) || 0);
const NONE = ["00000000-0000-0000-0000-000000000000"];

/** Counts rows per shift id from one table; empty when the column isn't there yet (migration not run). */
async function countBy(service: SupabaseClient, tenantId: string, from: string, column: string, ids: string[], extra?: (q: any) => any): Promise<Map<string, number>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out = new Map<string, number>();
  if (!ids.length) return out;
  let q = service.schema("hotel").from(from).select(column).eq("tenant_id", tenantId).in(column, ids).limit(50000);
  if (extra) q = extra(q);
  const { data, error } = await q;
  if (error) return out;
  for (const r of (data ?? []) as unknown as Record<string, string>[]) out.set(r[column], (out.get(r[column]) ?? 0) + 1);
  return out;
}

/**
 * Shifts started in the last `days` days, newest first. `departments` null means every department; `userId` one
 * person. `withMoney` false hides the amounts (only managers see them).
 */
export async function loadShiftHistory(
  service: SupabaseClient,
  tenantId: string,
  opts: { departments: string[] | null; userId?: string | null; days: number; withMoney: boolean; limit?: number },
): Promise<ShiftHistoryRow[]> {
  const since = new Date(Date.now() - opts.days * 86_400_000).toISOString();
  let q = service.schema("hotel").from("staff_shifts").select("*").eq("tenant_id", tenantId).gte("started_at", since).order("started_at", { ascending: false }).limit(opts.limit ?? 200);
  if (opts.departments) q = q.in("department", opts.departments.length ? opts.departments : ["none"]);
  if (opts.userId) q = q.eq("user_id", opts.userId);
  const { data, error } = await q;
  if (error || !data?.length) return [];
  const shifts = data.map((r) => mapDuty(r as Record<string, unknown>));
  const ids = shifts.map((s) => s.id);
  const drawerIds = shifts.map((s) => s.cashSessionId).filter(Boolean) as string[];
  const fbTills = shifts.filter((s) => s.tillSessionId && s.department !== "outlet").map((s) => s.tillSessionId!) ;
  const posTills = shifts.filter((s) => s.tillSessionId && s.department === "outlet").map((s) => s.tillSessionId!);
  const h = service.schema("hotel");

  const [checkIns, checkOuts, payments, deposits, fbOrders, fbPayments, posSales, bumps, stock, drawers, fbSessions, posSessions] = await Promise.all([
    countBy(service, tenantId, "reservations", "checked_in_shift_id", ids),
    countBy(service, tenantId, "reservations", "checked_out_shift_id", ids),
    countBy(service, tenantId, "folio_transactions", "cash_float_session_id", drawerIds, (x) => x.eq("kind", "payment").is("voided_at", null)),
    // A deposit keeps its drawer on its own row, not on the bill line it becomes.
    countBy(service, tenantId, "reservation_deposits", "cash_float_session_id", drawerIds),
    countBy(service, tenantId, "fb_orders", "staff_shift_id", ids),
    countBy(service, tenantId, "fb_order_payments", "staff_shift_id", ids),
    countBy(service, tenantId, "outlet_sales", "staff_shift_id", ids),
    countBy(service, tenantId, "fb_order_items", "ready_shift_id", ids),
    countBy(service, tenantId, "inventory_stock_movements", "staff_shift_id", ids),
    opts.withMoney && drawerIds.length
      ? h.from("cash_float_sessions").select("id, opening_balance, expected_balance, closing_balance, variance, closed_at").eq("tenant_id", tenantId).in("id", drawerIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    opts.withMoney && fbTills.length
      ? h.from("fb_cash_sessions").select("id, status, opening_float, expected_cash, counted_cash, variance").eq("tenant_id", tenantId).in("id", fbTills.length ? fbTills : NONE)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    opts.withMoney && posTills.length
      ? h.from("outlet_shifts").select("id, status, opening_float, expected_cash, counted_cash, over_short").eq("tenant_id", tenantId).in("id", posTills.length ? posTills : NONE)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);
  const byId = (rows: Record<string, unknown>[] | null | undefined) => new Map((rows ?? []).map((r) => [r.id as string, r]));
  const drawerMap = byId(drawers.data as Record<string, unknown>[]);
  const fbMap = byId(fbSessions.data as Record<string, unknown>[]);
  const posMap = byId(posSessions.data as Record<string, unknown>[]);

  return shifts.map((s) => {
    let money: ShiftMoney | null = null;
    if (opts.withMoney) {
      const d = s.cashSessionId ? drawerMap.get(s.cashSessionId) : undefined;
      const t = s.tillSessionId ? (s.department === "outlet" ? posMap.get(s.tillSessionId) : fbMap.get(s.tillSessionId)) : undefined;
      if (d) {
        money = { kind: "drawer", float: n(d.opening_balance) ?? 0, expected: n(d.expected_balance), counted: n(d.closing_balance), variance: n(d.variance), open: !d.closed_at };
      } else if (t) {
        money = {
          kind: s.department === "outlet" ? "pos" : "till",
          float: n(t.opening_float) ?? 0,
          expected: n(t.expected_cash),
          counted: n(t.counted_cash),
          variance: n(s.department === "outlet" ? t.over_short : t.variance),
          open: t.status === "open",
        };
      }
    }
    return {
      ...s,
      label: shiftLabel(s.department),
      hours: s.endedAt ? Math.round(hoursBetween(s.startedAt, new Date(s.endedAt)) * 10) / 10 : null,
      actions: {
        checkIns: checkIns.get(s.id) ?? 0,
        checkOuts: checkOuts.get(s.id) ?? 0,
        payments: s.cashSessionId ? (payments.get(s.cashSessionId) ?? 0) + (deposits.get(s.cashSessionId) ?? 0) : 0,
        fbOrders: fbOrders.get(s.id) ?? 0,
        fbPayments: fbPayments.get(s.id) ?? 0,
        posSales: posSales.get(s.id) ?? 0,
        kitchenBumps: bumps.get(s.id) ?? 0,
        stockMoves: stock.get(s.id) ?? 0,
      },
      money,
    };
  });
}

/** What a shift did, in words: "3 check-ins · 2 payments". Empty when nothing carries its id. */
export function describeActions(a: ShiftActions): string {
  const parts: [number, string, string][] = [
    [a.checkIns, "check-in", "check-ins"],
    [a.checkOuts, "check-out", "check-outs"],
    [a.payments, "payment", "payments"],
    [a.fbOrders, "order", "orders"],
    [a.fbPayments, "F&B payment", "F&B payments"],
    [a.posSales, "sale", "sales"],
    [a.kitchenBumps, "dish ready", "dishes ready"],
    [a.stockMoves, "stock movement", "stock movements"],
  ];
  return parts.filter(([c]) => c > 0).map(([c, one, many]) => `${c} ${c === 1 ? one : many}`).join(" · ");
}

export const actionTotal = (a: ShiftActions) => a.checkIns + a.checkOuts + a.payments + a.fbOrders + a.fbPayments + a.posSales + a.kitchenBumps + a.stockMoves;

/** Per person: shifts, hours worked (ended shifts), actions, the sum of their counted variances, auto-closed shifts. */
export function totalsByPerson(rows: ShiftHistoryRow[]): PersonTotal[] {
  const map = new Map<string, PersonTotal>();
  for (const r of rows) {
    const t = map.get(r.userId) ?? { userId: r.userId, userName: r.userName ?? "Unnamed staff", shifts: 0, hours: 0, actions: 0, variance: 0, autoClosed: 0 };
    t.shifts += 1;
    t.hours += r.hours ?? 0;
    t.actions += actionTotal(r.actions);
    t.variance += r.money?.variance ?? 0;
    if (r.endKind === "auto_closed") t.autoClosed += 1;
    map.set(r.userId, t);
  }
  return [...map.values()].map((t) => ({ ...t, hours: Math.round(t.hours * 10) / 10, variance: Math.round(t.variance * 100) / 100 })).sort((a, b) => b.hours - a.hours);
}
