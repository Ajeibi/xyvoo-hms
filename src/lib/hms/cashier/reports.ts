import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReportCell, ReportDocument, ReportSection } from "@/lib/hms/reports/model";
import { addDays, formatLongDate, hotelDate, hotelDayStart } from "@/lib/hms/reports/dates";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { listCashups } from "@/lib/hms/cashier/cashups";
import { mapShift, round2 } from "@/lib/hms/cashier/shifts";

/*
 * The Cashier's reports. They build the same ReportDocument the rest of the report library does, so the screen,
 * the CSV, the Excel file and the PDF all come from the shared exporter. A cashier sees only their own figures
 * (`cashierId` set); a head of department, Accounts and managers see everyone's (`cashierId` null).
 */

export type CashierReportKey = "shift-summary" | "daily-cashup" | "payments-by-method" | "variances" | "voids-refunds" | "receipts-register";

export const CASHIER_REPORTS: { key: CashierReportKey; title: string; description: string }[] = [
  { key: "shift-summary", title: "Shift summary", description: "Every shift: float, expected, counted and variance." },
  { key: "daily-cashup", title: "Daily cash-up", description: "The cash-ups cashiers submitted, with expected against counted." },
  { key: "payments-by-method", title: "Payments by method", description: "Cash, card machine and bank transfer, by cashier." },
  { key: "variances", title: "Variances over time", description: "How far counts were from expected, day by day." },
  { key: "voids-refunds", title: "Voids and refunds log", description: "Cancelled receipts and money handed back, with who approved." },
  { key: "receipts-register", title: "Receipts register", description: "Every receipt in number order, cancelled ones included." },
];

export function isCashierReportKey(v: string): v is CashierReportKey {
  return CASHIER_REPORTS.some((r) => r.key === v);
}

type Ctx = { service: SupabaseClient; tenantId: string; currency: string; timeZone: string; cashierId: string | null };

const money = (v: number | null): ReportCell => ({ v, kind: "money" });
const num = (v: number | null): ReportCell => ({ v, kind: "number" });
const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};
const METHOD: Record<string, string> = { cash: "Cash", pos: "Card machine", card: "Card machine", transfer: "Bank transfer" };
const clock = (iso: string | null, tz: string) => (iso ? `${hotelDate(iso, tz)} ${new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(iso))}` : "");

function bounds(ctx: Ctx, from: string, to: string) {
  return { start: hotelDayStart(from, ctx.timeZone), end: hotelDayStart(addDays(to, 1), ctx.timeZone) };
}

async function names(tenantId: string): Promise<Map<string, string>> {
  const people = await getDepartmentLoginsForTenant(tenantId, { includeSuspended: true }).catch(() => []);
  return new Map(people.map((p) => [p.userId, p.fullName]));
}

const subtitle = (from: string, to: string, own: boolean) => `${from === to ? formatLongDate(from) : `${formatLongDate(from)} to ${formatLongDate(to)}`}${own ? " · your figures only" : " · all cashiers"}`;

async function shiftSummary(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const { start, end } = bounds(ctx, from, to);
  let q = ctx.service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", ctx.tenantId).gte("opened_at", start).lt("opened_at", end).order("opened_at", { ascending: true }).limit(2000);
  if (ctx.cashierId) q = q.eq("opened_by", ctx.cashierId);
  const shifts = ((await q).data ?? []).map((r) => mapShift(r as Record<string, unknown>));
  const closed = shifts.filter((s) => s.closed_at);
  return [
    {
      title: "Shifts",
      columns: [
        { key: "cashier", label: "Cashier", kind: "text" },
        { key: "opened", label: "Opened", kind: "text" },
        { key: "closed", label: "Closed", kind: "text" },
        { key: "opening", label: "Opening float", kind: "money" },
        { key: "expected", label: "Expected cash", kind: "money" },
        { key: "counted", label: "Counted cash", kind: "money" },
        { key: "variance", label: "Variance", kind: "money" },
        { key: "card", label: "Card machine", kind: "money" },
        { key: "transfer", label: "Bank transfer", kind: "money" },
        { key: "status", label: "Status", kind: "text" },
      ],
      rows: shifts.map((s) => ({
        cashier: s.opened_by_name ?? "Cashier",
        opened: clock(s.opened_at, ctx.timeZone),
        closed: s.closed_at ? clock(s.closed_at, ctx.timeZone) : "Still open",
        opening: money(s.opening_balance),
        expected: money(s.expected_balance),
        counted: money(s.closing_balance),
        variance: money(s.variance),
        card: money(s.card_expected),
        transfer: money(s.transfer_expected),
        status: !s.closed_at ? "Open" : s.review_status === "flagged" ? "Flagged for review" : s.review_status === "reviewed" ? "Reviewed" : "Closed",
      })),
      totals: shifts.length
        ? {
            cashier: "Total",
            opening: money(round2(shifts.reduce((t, s) => t + s.opening_balance, 0))),
            expected: money(round2(closed.reduce((t, s) => t + n(s.expected_balance), 0))),
            counted: money(round2(closed.reduce((t, s) => t + n(s.closing_balance), 0))),
            variance: money(round2(closed.reduce((t, s) => t + n(s.variance), 0))),
            card: money(round2(closed.reduce((t, s) => t + n(s.card_expected), 0))),
            transfer: money(round2(closed.reduce((t, s) => t + n(s.transfer_expected), 0))),
          }
        : undefined,
      emptyMessage: "No shifts were opened in this period.",
    },
  ];
}

async function dailyCashup(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const rows = await listCashups(ctx.service, ctx.tenantId, { cashierId: ctx.cashierId, from, to, limit: 1000 });
  return [
    {
      title: "Cash-ups",
      columns: [
        { key: "date", label: "Business date", kind: "text" },
        { key: "cashier", label: "Cashier", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
        { key: "expected", label: "Expected cash", kind: "money" },
        { key: "counted", label: "Counted cash", kind: "money" },
        { key: "variance", label: "Variance", kind: "money" },
        { key: "receipts", label: "Receipts", kind: "money" },
        { key: "voids", label: "Voids", kind: "money" },
        { key: "refunds", label: "Refunds", kind: "money" },
        { key: "paidOut", label: "Paid out", kind: "money" },
        { key: "drops", label: "Drops", kind: "money" },
        { key: "reviewer", label: "Reviewed by", kind: "text" },
      ],
      rows: rows.map((c) => ({
        date: c.businessDate,
        cashier: c.cashierName,
        status: c.status === "accepted" ? "Accepted" : c.status === "returned" ? "Returned" : "Waiting for review",
        expected: money(c.expectedCash),
        counted: money(c.countedCash),
        variance: money(c.variance),
        receipts: money(c.summary?.receipts.amount ?? null),
        voids: money(c.summary?.voids.amount ?? null),
        refunds: money(c.summary?.refunds.amount ?? null),
        paidOut: money(c.summary?.paidOut ?? null),
        drops: money(c.summary?.drops ?? null),
        reviewer: c.reviewedByName ?? "",
      })),
      totals: rows.length ? { date: "Total", expected: money(round2(rows.reduce((t, c) => t + c.expectedCash, 0))), counted: money(round2(rows.reduce((t, c) => t + c.countedCash, 0))), variance: money(round2(rows.reduce((t, c) => t + c.variance, 0))) } : undefined,
      emptyMessage: "No cash-ups were submitted in this period.",
    },
  ];
}

async function paymentsByMethod(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const { start, end } = bounds(ctx, from, to);
  let q = ctx.service.schema("hotel").from("cashier_receipts").select("amount,method,cashier_name,cashier_id").eq("tenant_id", ctx.tenantId).is("voided_at", null).gte("issued_at", start).lt("issued_at", end).limit(10000);
  if (ctx.cashierId) q = q.eq("cashier_id", ctx.cashierId);
  const data = (await q).data ?? [];
  const byMethod = new Map<string, { count: number; amount: number }>();
  const byCashier = new Map<string, Record<string, number>>();
  for (const r of data) {
    const m = r.method as string;
    const a = byMethod.get(m) ?? { count: 0, amount: 0 };
    a.count += 1;
    a.amount = round2(a.amount + n(r.amount));
    byMethod.set(m, a);
    const who = (r.cashier_name as string | null) ?? "Cashier";
    const c = byCashier.get(who) ?? {};
    c[m] = round2((c[m] ?? 0) + n(r.amount));
    byCashier.set(who, c);
  }
  const total = round2([...byMethod.values()].reduce((t, v) => t + v.amount, 0));
  return [
    {
      title: "By method",
      columns: [
        { key: "method", label: "Method", kind: "text" },
        { key: "count", label: "Receipts", kind: "number" },
        { key: "amount", label: "Amount", kind: "money" },
        { key: "share", label: "Share", kind: "percent" },
      ],
      rows: [...byMethod.entries()].map(([m, v]) => ({ method: METHOD[m] ?? m, count: num(v.count), amount: money(v.amount), share: { v: total > 0 ? Math.round((v.amount / total) * 1000) / 10 : null, kind: "percent" as const } })),
      totals: byMethod.size ? { method: "Total", count: num([...byMethod.values()].reduce((t, v) => t + v.count, 0)), amount: money(total) } : undefined,
      emptyMessage: "No payments were recorded in this period.",
    },
    {
      title: "By cashier",
      columns: [
        { key: "cashier", label: "Cashier", kind: "text" },
        { key: "cash", label: "Cash", kind: "money" },
        { key: "pos", label: "Card machine", kind: "money" },
        { key: "transfer", label: "Bank transfer", kind: "money" },
        { key: "total", label: "Total", kind: "money" },
      ],
      rows: [...byCashier.entries()].map(([who, c]) => ({ cashier: who, cash: money(c.cash ?? 0), pos: money((c.pos ?? 0) + (c.card ?? 0)), transfer: money(c.transfer ?? 0), total: money(round2(Object.values(c).reduce((t, v) => t + v, 0))) })),
      emptyMessage: "No payments were recorded in this period.",
    },
  ];
}

async function variances(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const { start, end } = bounds(ctx, from, to);
  let q = ctx.service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", ctx.tenantId).not("closed_at", "is", null).gte("closed_at", start).lt("closed_at", end).order("closed_at", { ascending: true }).limit(2000);
  if (ctx.cashierId) q = q.eq("opened_by", ctx.cashierId);
  const shifts = ((await q).data ?? []).map((r) => mapShift(r as Record<string, unknown>));
  const byDay = new Map<string, { shifts: number; net: number; abs: number; flagged: number }>();
  for (const s of shifts) {
    const day = hotelDate(s.closed_at!, ctx.timeZone);
    const d = byDay.get(day) ?? { shifts: 0, net: 0, abs: 0, flagged: 0 };
    d.shifts += 1;
    d.net = round2(d.net + n(s.variance));
    d.abs = round2(d.abs + Math.abs(n(s.variance)));
    if (s.review_status === "flagged") d.flagged += 1;
    byDay.set(day, d);
  }
  return [
    {
      title: "By day",
      columns: [
        { key: "date", label: "Date closed", kind: "text" },
        { key: "shifts", label: "Shifts", kind: "number" },
        { key: "net", label: "Net variance", kind: "money" },
        { key: "abs", label: "Total off (ignoring sign)", kind: "money" },
        { key: "flagged", label: "Flagged", kind: "number" },
      ],
      rows: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, shifts: num(d.shifts), net: money(d.net), abs: money(d.abs), flagged: num(d.flagged) })),
      emptyMessage: "No shifts were closed in this period.",
    },
    {
      title: "Shifts with a variance",
      columns: [
        { key: "date", label: "Closed", kind: "text" },
        { key: "cashier", label: "Cashier", kind: "text" },
        { key: "variance", label: "Variance", kind: "money" },
        { key: "reason", label: "Reason given", kind: "text" },
        { key: "review", label: "Review", kind: "text" },
      ],
      rows: shifts
        .filter((s) => Math.abs(n(s.variance)) >= 0.01)
        .map((s) => ({ date: clock(s.closed_at, ctx.timeZone), cashier: s.opened_by_name ?? "Cashier", variance: money(s.variance), reason: s.variance_reason ?? "", review: s.review_status === "reviewed" ? `Reviewed by ${s.reviewed_by_name ?? "a manager"}` : s.review_status === "flagged" ? "Waiting for review" : "Within tolerance" })),
      emptyMessage: "Every count in this period matched.",
    },
  ];
}

async function voidsRefunds(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const { start, end } = bounds(ctx, from, to);
  let v = ctx.service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", ctx.tenantId).not("voided_at", "is", null).gte("voided_at", start).lt("voided_at", end).order("voided_at", { ascending: true }).limit(2000);
  if (ctx.cashierId) v = v.eq("cashier_id", ctx.cashierId);
  let r = ctx.service.schema("hotel").from("folio_transactions").select("id,amount,method,description,posted_by,created_at,reference").eq("tenant_id", ctx.tenantId).eq("kind", "refund").is("voided_at", null).gte("created_at", start).lt("created_at", end).order("created_at", { ascending: true }).limit(2000);
  if (ctx.cashierId) r = r.eq("posted_by", ctx.cashierId);
  const [voided, refunds, who] = await Promise.all([v, r, names(ctx.tenantId)]);
  return [
    {
      title: "Cancelled receipts",
      columns: [
        { key: "when", label: "Cancelled", kind: "text" },
        { key: "receipt", label: "Receipt", kind: "text" },
        { key: "amount", label: "Amount", kind: "money" },
        { key: "method", label: "Method", kind: "text" },
        { key: "by", label: "Cancelled by", kind: "text" },
        { key: "approved", label: "Approved by", kind: "text" },
        { key: "reason", label: "Reason", kind: "text" },
      ],
      rows: (voided.data ?? []).map((x) => ({ when: clock(x.voided_at as string, ctx.timeZone), receipt: x.receipt_no as string, amount: money(n(x.amount)), method: METHOD[x.method as string] ?? (x.method as string), by: (x.voided_by_name as string | null) ?? "", approved: (x.void_approved_by_name as string | null) ?? "", reason: (x.void_reason as string | null) ?? "" })),
      emptyMessage: "No receipt was cancelled in this period.",
    },
    {
      title: "Refunds",
      columns: [
        { key: "when", label: "When", kind: "text" },
        { key: "by", label: "Recorded by", kind: "text" },
        { key: "amount", label: "Amount", kind: "money" },
        { key: "method", label: "Method", kind: "text" },
        { key: "detail", label: "Detail", kind: "text" },
      ],
      rows: (refunds.data ?? []).map((x) => ({ when: clock(x.created_at as string, ctx.timeZone), by: who.get(x.posted_by as string) ?? "", amount: money(Math.abs(n(x.amount))), method: METHOD[x.method as string] ?? (x.method as string), detail: (x.description as string | null) ?? "" })),
      emptyMessage: "No refund was recorded in this period.",
    },
  ];
}

async function receiptsRegister(ctx: Ctx, from: string, to: string): Promise<ReportSection[]> {
  const { start, end } = bounds(ctx, from, to);
  let q = ctx.service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", ctx.tenantId).gte("issued_at", start).lt("issued_at", end).order("receipt_number", { ascending: true }).limit(5000);
  if (ctx.cashierId) q = q.eq("cashier_id", ctx.cashierId);
  const data = (await q).data ?? [];
  const live = data.filter((x) => !x.voided_at);
  return [
    {
      title: "Receipts",
      columns: [
        { key: "no", label: "Receipt", kind: "text" },
        { key: "issued", label: "Issued", kind: "text" },
        { key: "guest", label: "Guest", kind: "text" },
        { key: "room", label: "Room", kind: "text" },
        { key: "folio", label: "Folio", kind: "text" },
        { key: "method", label: "Method", kind: "text" },
        { key: "reference", label: "Reference", kind: "text" },
        { key: "amount", label: "Amount", kind: "money" },
        { key: "cashier", label: "Cashier", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
      ],
      rows: data.map((x) => ({ no: x.receipt_no as string, issued: clock(x.issued_at as string, ctx.timeZone), guest: (x.guest_name as string | null) ?? "", room: (x.room_code as string | null) ?? "", folio: (x.folio_number as string | null) ?? "", method: METHOD[x.method as string] ?? (x.method as string), reference: (x.reference as string | null) ?? "", amount: money(n(x.amount)), cashier: (x.cashier_name as string | null) ?? "", status: x.voided_at ? "Cancelled" : "Valid" })),
      totals: data.length ? { no: "Total of valid receipts", amount: money(round2(live.reduce((t, x) => t + n(x.amount), 0))) } : undefined,
      emptyMessage: "No receipt was issued in this period.",
    },
  ];
}

export async function buildCashierReport(key: CashierReportKey, ctx: Ctx, from: string, to: string): Promise<ReportDocument> {
  const def = CASHIER_REPORTS.find((r) => r.key === key)!;
  const sections =
    key === "shift-summary" ? await shiftSummary(ctx, from, to)
    : key === "daily-cashup" ? await dailyCashup(ctx, from, to)
    : key === "payments-by-method" ? await paymentsByMethod(ctx, from, to)
    : key === "variances" ? await variances(ctx, from, to)
    : key === "voids-refunds" ? await voidsRefunds(ctx, from, to)
    : await receiptsRegister(ctx, from, to);
  return {
    key: `cashier-${key}`,
    title: def.title,
    subtitle: subtitle(from, to, Boolean(ctx.cashierId)),
    currency: ctx.currency,
    sections,
    notes: ["Figures are what was recorded at the Cashier. The HMS records cash, card machine and bank transfer payments; it never takes them."],
  };
}
