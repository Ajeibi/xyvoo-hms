import { z } from "zod";
import { methodLabel } from "@/lib/hms/outlet-till-rules";
import { MOVEMENT_LABELS, type MovementType } from "@/lib/hms/outlet-stock-rules";

/*
 * Reports of a point of sale (outlets plan, Phase 10): the sums behind the Reports page, the dashboard tiles and
 * the night audit's outlet totals. Pure, so the screens and the tests agree. Shop / service sales come from the
 * outlet till; Bar / food sales come from its F&B outlet and are mapped into the same shape (cost unknown there).
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export type ReportSaleLine = { productId: string; name: string; qty: number; lineTotal: number; unitCost: number };
export type ReportSale = {
  id: string;
  shiftId: string | null;
  status: "completed" | "voided";
  subtotal: number;
  discount: number;
  total: number;
  costTotal: number;
  soldByName: string | null;
  businessDate: string;
  lines: ReportSaleLine[];
  payments: { method: string; amount: number }[];
};
export type ReportShift = { id: string; openedAt: string; openedByName: string | null; closedAt: string | null; status: "open" | "closed"; overShort: number | null };

export type ItemRow = { productId: string; name: string; qty: number; revenue: number; cost: number; profit: number };
export type StaffRow = { name: string; sales: number; total: number };
export type ShiftRow = ReportShift & { sales: number; total: number };
export type MethodRow = { method: string; label: string; count: number; amount: number };
export type DayRow = { date: string; sales: number; total: number };

export type SalesReport = {
  totals: { sales: number; voided: number; voidedValue: number; gross: number; discounts: number; net: number; cost: number; profit: number; margin: number | null; average: number };
  byItem: ItemRow[];
  byStaff: StaffRow[];
  byShift: ShiftRow[];
  byMethod: MethodRow[];
  byDay: DayRow[];
};

/** Sales by item, staff, shift, payment method and day. Voided sales are counted apart and left out of every figure. */
export function salesReport(sales: readonly ReportSale[], shifts: readonly ReportShift[] = []): SalesReport {
  const done = sales.filter((s) => s.status === "completed");
  const voided = sales.filter((s) => s.status === "voided");
  const items = new Map<string, ItemRow>();
  const staff = new Map<string, StaffRow>();
  const byShift = new Map<string, { sales: number; total: number }>();
  const methods = new Map<string, MethodRow>();
  const days = new Map<string, DayRow>();

  for (const s of done) {
    for (const l of s.lines) {
      const row = items.get(l.productId) ?? { productId: l.productId, name: l.name, qty: 0, revenue: 0, cost: 0, profit: 0 };
      row.qty += l.qty;
      row.revenue += l.lineTotal;
      row.cost += l.qty * l.unitCost;
      items.set(l.productId, row);
    }
    const who = s.soldByName?.trim() || "Unknown";
    const st = staff.get(who) ?? { name: who, sales: 0, total: 0 };
    st.sales += 1;
    st.total += s.total;
    staff.set(who, st);
    if (s.shiftId) {
      const sh = byShift.get(s.shiftId) ?? { sales: 0, total: 0 };
      sh.sales += 1;
      sh.total += s.total;
      byShift.set(s.shiftId, sh);
    }
    for (const p of s.payments) {
      const m = methods.get(p.method) ?? { method: p.method, label: methodLabel(p.method), count: 0, amount: 0 };
      m.count += 1;
      m.amount += p.amount;
      methods.set(p.method, m);
    }
    const d = days.get(s.businessDate) ?? { date: s.businessDate, sales: 0, total: 0 };
    d.sales += 1;
    d.total += s.total;
    days.set(s.businessDate, d);
  }

  const gross = round2(done.reduce((t, s) => t + s.subtotal, 0));
  const discounts = round2(done.reduce((t, s) => t + s.discount, 0));
  const net = round2(done.reduce((t, s) => t + s.total, 0));
  const cost = round2(done.reduce((t, s) => t + s.costTotal, 0));
  return {
    totals: {
      sales: done.length,
      voided: voided.length,
      voidedValue: round2(voided.reduce((t, s) => t + s.total, 0)),
      gross,
      discounts,
      net,
      cost,
      profit: round2(net - cost),
      margin: net > 0 ? Math.round(((net - cost) / net) * 1000) / 10 : null,
      average: done.length ? round2(net / done.length) : 0,
    },
    byItem: [...items.values()]
      .map((r) => ({ ...r, qty: round3(r.qty), revenue: round2(r.revenue), cost: round2(r.cost), profit: round2(r.revenue - r.cost) }))
      .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name)),
    byStaff: [...staff.values()].map((r) => ({ ...r, total: round2(r.total) })).sort((a, b) => b.total - a.total),
    byShift: shifts
      .map((sh) => ({ ...sh, sales: byShift.get(sh.id)?.sales ?? 0, total: round2(byShift.get(sh.id)?.total ?? 0) }))
      .filter((r) => r.sales > 0 || r.status === "open" || r.overShort != null)
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt)),
    byMethod: [...methods.values()].map((r) => ({ ...r, amount: round2(r.amount) })).sort((a, b) => b.amount - a.amount),
    byDay: [...days.values()].map((r) => ({ ...r, total: round2(r.total) })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

// --- stock movement ---------------------------------------------------------------------------------------------

export type ReportMovement = { productId: string; type: MovementType; qty: number; unitCost: number };
export type MovementRow = { productId: string; name: string; unit: string; byType: Partial<Record<MovementType, number>>; net: number; netValue: number };
export type MovementTotals = { type: MovementType; label: string; qty: number; value: number }[];

/** What came in and went out per product over the period, and the value of each kind of movement at its cost. */
export function movementReport(moves: readonly ReportMovement[], products: ReadonlyMap<string, { name: string; unit: string }>): { rows: MovementRow[]; totals: MovementTotals } {
  const rows = new Map<string, MovementRow>();
  const totals = new Map<MovementType, { qty: number; value: number }>();
  for (const m of moves) {
    const p = products.get(m.productId);
    const row = rows.get(m.productId) ?? { productId: m.productId, name: p?.name ?? "Removed product", unit: p?.unit ?? "", byType: {}, net: 0, netValue: 0 };
    row.byType[m.type] = round3((row.byType[m.type] ?? 0) + m.qty);
    row.net = round3(row.net + m.qty);
    row.netValue = round2(row.netValue + m.qty * m.unitCost);
    rows.set(m.productId, row);
    const t = totals.get(m.type) ?? { qty: 0, value: 0 };
    t.qty += m.qty;
    t.value += m.qty * m.unitCost;
    totals.set(m.type, t);
  }
  return {
    rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)),
    totals: (Object.keys(MOVEMENT_LABELS) as MovementType[])
      .filter((t) => totals.has(t))
      .map((t) => ({ type: t, label: MOVEMENT_LABELS[t], qty: round3(totals.get(t)!.qty), value: round2(totals.get(t)!.value) })),
  };
}

/** On-hand value at average cost; stock below zero counts as nothing. */
export function stockValue(rows: readonly { onHand: number; avgCost: number }[]): number {
  return round2(rows.reduce((t, r) => t + (r.onHand > 0 ? r.onHand * r.avgCost : 0), 0));
}

// --- the period asked for ---------------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REPORT_DAYS = 92;

const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

/** The from/to dates in the address, or today; swapped when back to front, and at most MAX_REPORT_DAYS long. */
export function reportPeriod(params: { from?: string | string[]; to?: string | string[] }, today: string): { from: string; to: string; days: number; clipped: boolean } {
  const pick = (v: string | string[] | undefined) => (typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
  let from = pick(params.from) ?? today;
  let to = pick(params.to) ?? (pick(params.from) ? from : today);
  if (from > to) [from, to] = [to, from];
  let clipped = false;
  if (dayNumber(to) - dayNumber(from) + 1 > MAX_REPORT_DAYS) {
    from = new Date((dayNumber(to) - MAX_REPORT_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
    clipped = true;
  }
  return { from, to, days: dayNumber(to) - dayNumber(from) + 1, clipped };
}

// --- daily log --------------------------------------------------------------------------------------------------

const text = z.string().trim().max(4000).nullish().transform((v) => (v ? v : null));

export const DailyLogSchema = z
  .object({
    id: z.string().uuid().optional(),
    businessDate: z.string().regex(DATE).optional(),
    notes: text,
    incidents: text,
    handover: text,
  })
  .refine((v) => Boolean(v.notes || v.incidents || v.handover), { message: "Write something in at least one box." });

export type DailyLogEntry = {
  id: string;
  businessDate: string;
  notes: string | null;
  incidents: string | null;
  handover: string | null;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Entries grouped by business date, newest day first (entries keep the order they came in). */
export function groupLogByDay(entries: readonly DailyLogEntry[]): { date: string; entries: DailyLogEntry[] }[] {
  const days = new Map<string, DailyLogEntry[]>();
  for (const e of entries) days.set(e.businessDate, [...(days.get(e.businessDate) ?? []), e]);
  return [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => ({ date, entries: [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) }));
}

/** An entry can be changed by its author on the day it was written for, or by the HOD / owner / admin at any time. */
export function canEditLogEntry(entry: Pick<DailyLogEntry, "authorId" | "businessDate">, who: { userId: string | null; manages: boolean }, today: string): boolean {
  if (who.manages) return true;
  return Boolean(who.userId && entry.authorId === who.userId && entry.businessDate === today);
}

// --- one day across every point of sale (dashboard, night audit) -----------------------------------------------

export type OutletDayRow = {
  outletId: string;
  name: string;
  template: "retail" | "service" | "fnb";
  status: "active" | "paused";
  /** The books this day's sales went to. */
  books: "hotel" | "separate";
  sales: number;
  total: number;
  byMethod: Record<string, number>;
  shiftOpen: boolean;
};

export type OutletDayTotals = { sales: number; total: number; hotelBooks: number; separateBooks: number; byMethod: Record<string, number> };

export function outletDayTotals(rows: readonly OutletDayRow[]): OutletDayTotals {
  const byMethod: Record<string, number> = {};
  for (const r of rows) for (const [m, a] of Object.entries(r.byMethod)) byMethod[m] = round2((byMethod[m] ?? 0) + a);
  return {
    sales: rows.reduce((t, r) => t + r.sales, 0),
    total: round2(rows.reduce((t, r) => t + r.total, 0)),
    hotelBooks: round2(rows.filter((r) => r.books === "hotel").reduce((t, r) => t + r.total, 0)),
    separateBooks: round2(rows.filter((r) => r.books === "separate").reduce((t, r) => t + r.total, 0)),
    byMethod,
  };
}

/** F&B settles with these method names; the outlet reports use the till's. */
export function fbMethod(method: string | null | undefined): string {
  if (method === "room_charge") return "room";
  if (method === "card") return "pos";
  return method || "cash";
}
