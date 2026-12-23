import type { SupabaseClient } from "@supabase/supabase-js";
import { hotelDateTime, zonedDayBounds, type BusinessDateInfo } from "@/lib/hms/business-date";
import { countBuckets, listSettleable, type SettleRow } from "@/lib/hms/cashier/folios";
import { getHandover, getOpenShift, mapShift, shiftFigures, staleOpenShifts, round2, type ShiftFigures, type ShiftRow } from "@/lib/hms/cashier/shifts";
import type { CashierSettings } from "@/lib/hms/cashier/settings";

/*
 * Everything the Cashier home screen shows, read in one go. "Mine" is the signed-in cashier; "the hotel" is every
 * cashier. Each block comes back with its own empty case so the screen can say plainly when there is nothing.
 */

export type MethodTotals = { cash: number; pos: number; transfer: number; total: number; count: number };

export type CashierAlert = { key: string; tone: "red" | "amber" | "blue"; title: string; detail: string; href: string };

export type FbBill = { id: string; orderNumber: string; status: string; amount: number; createdAt: string };

export type CashierDashboard = {
  businessDate: string;
  shift: ShiftFigures | null;
  handover: { sessionId: string; closedAt: string; closedByName: string; amount: number } | null;
  suggestedFloat: number;
  folios: { rows: SettleRow[]; counts: ReturnType<typeof countBuckets>; totalWaiting: number };
  restaurant: { available: boolean; open: FbBill[]; postedToRoomToday: { count: number; amount: number } };
  receipts: { mine: MethodTotals; hotel: MethodTotals };
  alerts: CashierAlert[];
};

const emptyTotals = (): MethodTotals => ({ cash: 0, pos: 0, transfer: 0, total: 0, count: 0 });

function addTo(t: MethodTotals, method: string, amount: number) {
  if (method === "cash") t.cash = round2(t.cash + amount);
  else if (method === "pos" || method === "card") t.pos = round2(t.pos + amount);
  else if (method === "transfer") t.transfer = round2(t.transfer + amount);
  else return;
  t.total = round2(t.total + amount);
  t.count += 1;
}

export async function loadCashierDashboard(
  service: SupabaseClient,
  p: { tenantId: string; slug: string; userId: string; seesAll: boolean; canReview: boolean; info: BusinessDateInfo; settings: CashierSettings },
): Promise<CashierDashboard> {
  const { start, end } = zonedDayBounds(p.info.businessDate, p.info.timeZone);
  const base = `/hms/${p.slug}/cashier`;

  const [openShift, handover, settle, receiptsToday, openBills, roomBills, stale, flagged, waiting, approvals] = await Promise.all([
    getOpenShift(service, p.tenantId, p.userId),
    getHandover(service, p.tenantId),
    listSettleable(service, p.tenantId, p.info.businessDate),
    service.schema("hotel").from("cashier_receipts").select("amount,method,cashier_id").eq("tenant_id", p.tenantId).is("voided_at", null).gte("issued_at", start).lt("issued_at", end),
    service.schema("hotel").from("fb_orders").select("id,order_number,status,subtotal,created_at").eq("tenant_id", p.tenantId).in("status", ["open", "sent_to_kitchen", "ready"]).order("created_at", { ascending: true }).limit(12),
    service.schema("hotel").from("fb_orders").select("subtotal").eq("tenant_id", p.tenantId).eq("status", "closed").eq("settlement_method", "room_charge").gte("closed_at", start).lt("closed_at", end),
    staleOpenShifts(service, p.tenantId, start, p.seesAll ? null : p.userId),
    (() => {
      let q = service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", p.tenantId).eq("review_status", "flagged").order("closed_at", { ascending: false }).limit(10);
      if (!p.seesAll) q = q.eq("opened_by", p.userId);
      return q;
    })(),
    p.canReview ? service.schema("hotel").from("cashier_cashups").select("id,cashier_name,business_date").eq("tenant_id", p.tenantId).eq("status", "submitted").limit(20) : Promise.resolve({ data: [] as { id: string; cashier_name: string | null; business_date: string }[], error: null }),
    p.seesAll ? service.schema("hotel").from("notifications").select("id,title,body,created_at").eq("tenant_id", p.tenantId).eq("type", "cashier_approval_needed").gte("created_at", new Date(Date.now() - 4 * 3600_000).toISOString()).order("created_at", { ascending: false }).limit(5) : Promise.resolve({ data: [] as { id: string; title: string; body: string }[], error: null }),
  ]);

  const shift = openShift ? await shiftFigures(service, openShift) : null;

  const mine = emptyTotals();
  const hotel = emptyTotals();
  for (const r of receiptsToday.data ?? []) {
    const amount = Number(r.amount) || 0;
    addTo(hotel, r.method as string, amount);
    if (r.cashier_id === p.userId) addTo(mine, r.method as string, amount);
  }

  const alerts: CashierAlert[] = [];
  for (const s of stale) {
    alerts.push({ key: `stale:${s.id}`, tone: "red", title: p.seesAll && s.opened_by !== p.userId ? `${s.opened_by_name ?? "A cashier"} left a shift open` : "You left a shift open", detail: `Opened ${hotelDateTime(s.opened_at, p.info.timeZone)}. Count the cash and close it.`, href: `${base}/shifts` });
  }
  for (const row of flagged.data ?? []) {
    const s: ShiftRow = mapShift(row as Record<string, unknown>);
    alerts.push({ key: `flag:${s.id}`, tone: "amber", title: `Float variance: ${s.opened_by_name ?? "cashier"}`, detail: `${(s.variance ?? 0) < 0 ? "Short" : "Over"} by ${Math.abs(s.variance ?? 0).toLocaleString("en-NG", { minimumFractionDigits: 2 })}${s.variance_reason ? `. "${s.variance_reason}"` : ""}. Waiting for a manager.`, href: `${base}/shifts` });
  }
  for (const a of approvals.data ?? []) alerts.push({ key: `appr:${a.id}`, tone: "blue", title: a.title, detail: a.body, href: base });
  for (const c of waiting.data ?? []) alerts.push({ key: `cashup:${c.id}`, tone: "blue", title: `Cash-up waiting: ${c.cashier_name ?? "cashier"}, ${c.business_date}`, detail: "Review it and accept it.", href: `${base}/reconciliation` });
  if (shift && p.settings.dropRequired && p.settings.dropLimit && shift.cash.expected > p.settings.dropLimit) {
    alerts.push({ key: "drop", tone: "amber", title: "Cash drop due", detail: `There is ${shift.cash.expected.toLocaleString("en-NG", { minimumFractionDigits: 2 })} in the drawer, over the ${p.settings.dropLimit.toLocaleString("en-NG")} limit. Drop some to the safe.`, href: `${base}/shifts` });
  }

  const bills: FbBill[] = (openBills.data ?? []).map((o) => ({ id: o.id as string, orderNumber: o.order_number as string, status: o.status as string, amount: Number(o.subtotal) || 0, createdAt: o.created_at as string }));
  const posted = roomBills.data ?? [];

  return {
    businessDate: p.info.businessDate,
    shift,
    handover,
    suggestedFloat: handover?.amount ?? p.settings.defaultOpeningFloat,
    folios: { rows: settle.slice(0, 25), counts: countBuckets(settle), totalWaiting: settle.length },
    restaurant: { available: !openBills.error, open: bills, postedToRoomToday: { count: posted.length, amount: round2(posted.reduce((s, o) => s + (Number(o.subtotal) || 0), 0)) } },
    receipts: { mine, hotel },
    alerts,
  };
}
