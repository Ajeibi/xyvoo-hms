import type { SupabaseClient } from "@supabase/supabase-js";
import { zonedDayBounds } from "@/lib/hms/business-date";
import { recordAudit } from "@/lib/hms/audit";
import { alertCashupReview } from "@/lib/hms/cashier/alerts";
import type { CashierAuth } from "@/lib/hms/cashier/auth";
import { listAdjustments, mapShift, round2, type ShiftRow } from "@/lib/hms/cashier/shifts";

/*
 * The daily cash-up. For one cashier and one business day it adds up the shifts: expected against counted cash,
 * card machine and bank transfer totals, voids, refunds, discounts, paid-ins, paid-outs and drops. The cashier
 * submits it; a manager or Accounts accepts it (never the cashier's own); once accepted it is read-only and
 * shows in Accounts as a posted summary. It records what was counted: it never touches the chart of accounts,
 * journals or the bank reconciliation, and the night audit still books the day's money.
 */

const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export type CashupSummary = {
  businessDate: string;
  cashierId: string;
  cashierName: string;
  shifts: number;
  openShifts: number;
  opening: number;
  cash: { expected: number; counted: number; variance: number };
  card: { expected: number; reported: number | null };
  transfer: { expected: number; reported: number | null };
  receipts: { count: number; amount: number };
  voids: { count: number; amount: number };
  refunds: { count: number; amount: number };
  discounts: { count: number; amount: number };
  paidIn: number;
  paidOut: number;
  drops: number;
  changeGiven: number;
  adjustments: number;
  flaggedShifts: number;
  varianceReasons: string[];
};

/** Adds up shifts into the figures a cash-up shows. Pure for the parts that don't need the database. */
export function sumShifts(shifts: ShiftRow[]) {
  const closed = shifts.filter((s) => s.closed_at);
  const sum = (f: (s: ShiftRow) => number | null) => round2(closed.reduce((t, s) => t + (f(s) ?? 0), 0));
  const reported = (f: (s: ShiftRow) => number | null) => (closed.some((s) => f(s) != null) ? sum(f) : null);
  return {
    opening: round2(shifts.reduce((t, s) => t + s.opening_balance, 0)),
    expected: sum((s) => s.expected_balance),
    counted: sum((s) => s.closing_balance),
    variance: sum((s) => s.variance),
    cardExpected: sum((s) => s.card_expected),
    cardReported: reported((s) => s.card_reported),
    transferExpected: sum((s) => s.transfer_expected),
    transferReported: reported((s) => s.transfer_reported),
  };
}

export async function shiftsForDay(service: SupabaseClient, tenantId: string, timeZone: string, businessDate: string, cashierId: string | null): Promise<ShiftRow[]> {
  const { start, end } = zonedDayBounds(businessDate, timeZone);
  let q = service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", tenantId).gte("opened_at", start).lt("opened_at", end).order("opened_at", { ascending: true });
  if (cashierId) q = q.eq("opened_by", cashierId);
  const { data } = await q;
  return (data ?? []).map((r) => mapShift(r as Record<string, unknown>));
}

/** One cashier's day. */
export async function buildCashupSummary(service: SupabaseClient, tenantId: string, timeZone: string, businessDate: string, cashierId: string, shiftsIn?: ShiftRow[]): Promise<CashupSummary> {
  const shifts = shiftsIn ?? (await shiftsForDay(service, tenantId, timeZone, businessDate, cashierId));
  const ids = shifts.map((s) => s.id);
  const { start, end } = zonedDayBounds(businessDate, timeZone);
  const [events, receipts, refunds, discounts, adjustments] = await Promise.all([
    ids.length ? service.schema("hotel").from("cashier_shift_events").select("kind,amount").eq("tenant_id", tenantId).in("shift_id", ids) : Promise.resolve({ data: [] as { kind: string; amount: number }[], error: null }),
    ids.length ? service.schema("hotel").from("cashier_receipts").select("amount,change_given,voided_at,method").eq("tenant_id", tenantId).in("shift_id", ids) : Promise.resolve({ data: [] as { amount: number; change_given: number; voided_at: string | null; method: string }[], error: null }),
    service.schema("hotel").from("folio_transactions").select("amount").eq("tenant_id", tenantId).eq("kind", "refund").eq("posted_by", cashierId).is("voided_at", null).gte("created_at", start).lt("created_at", end),
    service.schema("hotel").from("folio_transactions").select("amount").eq("tenant_id", tenantId).eq("kind", "discount").eq("posted_by", cashierId).is("voided_at", null).gte("created_at", start).lt("created_at", end),
    listAdjustments(service, tenantId, ids),
  ]);
  const ev = (k: string) => round2((events.data ?? []).filter((e) => e.kind === k).reduce((t, e) => t + n(e.amount), 0));
  const live = (receipts.data ?? []).filter((r) => !r.voided_at);
  const voided = (receipts.data ?? []).filter((r) => r.voided_at);
  const t = sumShifts(shifts);
  const amount = (rows: { amount: number | string }[] | null) => round2((rows ?? []).reduce((s, r) => s + Math.abs(n(r.amount)), 0));
  return {
    businessDate,
    cashierId,
    cashierName: shifts[0]?.opened_by_name ?? "Cashier",
    shifts: shifts.length,
    openShifts: shifts.filter((s) => !s.closed_at).length,
    opening: t.opening,
    cash: { expected: t.expected, counted: t.counted, variance: t.variance },
    card: { expected: t.cardExpected, reported: t.cardReported },
    transfer: { expected: t.transferExpected, reported: t.transferReported },
    receipts: { count: live.length, amount: round2(live.reduce((s, r) => s + n(r.amount), 0)) },
    voids: { count: voided.length, amount: round2(voided.reduce((s, r) => s + n(r.amount), 0)) },
    refunds: { count: refunds.data?.length ?? 0, amount: amount(refunds.data) },
    discounts: { count: discounts.data?.length ?? 0, amount: amount(discounts.data) },
    paidIn: ev("paid_in"),
    paidOut: ev("paid_out"),
    drops: ev("drop"),
    changeGiven: round2(live.filter((r) => r.method === "cash").reduce((s, r) => s + n(r.change_given), 0)),
    adjustments: round2(adjustments.reduce((s, a) => s + a.amount, 0)),
    flaggedShifts: shifts.filter((s) => s.review_status === "flagged").length,
    varianceReasons: shifts.map((s) => s.variance_reason).filter((r): r is string => Boolean(r)),
  };
}

export type CashupRow = {
  id: string;
  businessDate: string;
  cashierId: string;
  cashierName: string;
  status: "submitted" | "accepted" | "returned";
  summary: CashupSummary | null;
  expectedCash: number;
  countedCash: number;
  variance: number;
  note: string | null;
  submittedAt: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  postedAt: string | null;
};

function mapCashup(r: Record<string, unknown>): CashupRow {
  return {
    id: r.id as string,
    businessDate: r.business_date as string,
    cashierId: r.cashier_id as string,
    cashierName: (r.cashier_name as string | null) ?? "Cashier",
    status: r.status as CashupRow["status"],
    summary: (r.summary as CashupSummary | null) ?? null,
    expectedCash: n(r.expected_cash),
    countedCash: n(r.counted_cash),
    variance: n(r.variance),
    note: (r.note as string | null) ?? null,
    submittedAt: r.submitted_at as string,
    reviewedByName: (r.reviewed_by_name as string | null) ?? null,
    reviewedAt: (r.reviewed_at as string | null) ?? null,
    reviewNote: (r.review_note as string | null) ?? null,
    postedAt: (r.posted_at as string | null) ?? null,
  };
}

export async function listCashups(service: SupabaseClient, tenantId: string, f: { cashierId?: string | null; status?: string; from?: string; to?: string; limit?: number } = {}): Promise<CashupRow[]> {
  let q = service.schema("hotel").from("cashier_cashups").select("*").eq("tenant_id", tenantId).order("business_date", { ascending: false }).order("submitted_at", { ascending: false }).limit(f.limit ?? 120);
  if (f.cashierId) q = q.eq("cashier_id", f.cashierId);
  if (f.status) q = q.eq("status", f.status);
  if (f.from) q = q.gte("business_date", f.from);
  if (f.to) q = q.lte("business_date", f.to);
  const { data, error } = await q;
  if (error) return [];
  return (data ?? []).map((r) => mapCashup(r as Record<string, unknown>));
}

export type SubmitResult = { ok: true; cashup: CashupRow } | { ok: false; error: string; status: number };

export async function submitCashup(auth: CashierAuth, timeZone: string, businessDate: string, note?: string): Promise<SubmitResult> {
  const shifts = await shiftsForDay(auth.service, auth.tenant.id, timeZone, businessDate, auth.user.id);
  if (shifts.length === 0) return { ok: false, status: 400, error: "You have no shift on that day, so there is nothing to submit." };
  if (shifts.some((s) => !s.closed_at)) return { ok: false, status: 409, error: "Close your open shift first. A cash-up is for counted shifts." };
  const existing = await auth.service.schema("hotel").from("cashier_cashups").select("id,status").eq("tenant_id", auth.tenant.id).eq("business_date", businessDate).eq("cashier_id", auth.user.id).maybeSingle();
  if (existing.data?.status === "accepted") return { ok: false, status: 409, error: "That cash-up has already been accepted and is locked." };
  if (existing.data?.status === "submitted") return { ok: false, status: 409, error: "That cash-up is already submitted and waiting for review." };

  const summary = await buildCashupSummary(auth.service, auth.tenant.id, timeZone, businessDate, auth.user.id, shifts);
  const row = {
    tenant_id: auth.tenant.id,
    business_date: businessDate,
    cashier_id: auth.user.id,
    cashier_name: auth.actor.name,
    status: "submitted",
    summary,
    expected_cash: summary.cash.expected,
    counted_cash: summary.cash.counted,
    variance: summary.cash.variance,
    note: note?.trim() || null,
    submitted_at: new Date().toISOString(),
    reviewed_by: null,
    reviewed_by_name: null,
    reviewed_at: null,
    review_note: null,
  };
  const { data, error } = await auth.service.schema("hotel").from("cashier_cashups").upsert(row, { onConflict: "tenant_id,business_date,cashier_id" }).select("*").single();
  if (error || !data) return { ok: false, status: 500, error: error?.message ?? "Could not submit the cash-up." };
  const cashup = mapCashup(data as Record<string, unknown>);
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_cashup_submitted", entityType: "cashier_cashup", entityId: cashup.id, after: { businessDate, expected: summary.cash.expected, counted: summary.cash.counted, variance: summary.cash.variance } });
  await alertCashupReview({ tenantId: auth.tenant.id, cashupId: cashup.id, cashierName: auth.actor.name, businessDate, variance: summary.cash.variance });
  return { ok: true, cashup };
}

export async function reviewCashup(auth: CashierAuth, id: string, action: "accept" | "return", note?: string): Promise<SubmitResult> {
  if (!auth.canReview) return { ok: false, status: 403, error: "Only a manager or Accounts can review a cash-up." };
  const { data: found } = await auth.service.schema("hotel").from("cashier_cashups").select("*").eq("tenant_id", auth.tenant.id).eq("id", id).maybeSingle();
  if (!found) return { ok: false, status: 404, error: "That cash-up wasn't found." };
  const cashup = mapCashup(found as Record<string, unknown>);
  if (cashup.cashierId === auth.user.id) return { ok: false, status: 403, error: "You can't review your own cash-up. Someone else has to." };
  if (cashup.status !== "submitted") return { ok: false, status: 409, error: cashup.status === "accepted" ? "That cash-up is already accepted and locked." : "That cash-up was returned and is waiting for the cashier." };
  if (action === "return" && !note?.trim()) return { ok: false, status: 400, error: "Say what the cashier needs to put right." };
  const now = new Date().toISOString();
  const { data, error } = await auth.service
    .schema("hotel")
    .from("cashier_cashups")
    .update({
      status: action === "accept" ? "accepted" : "returned",
      reviewed_by: auth.user.id,
      reviewed_by_name: auth.actor.name,
      reviewed_at: now,
      review_note: note?.trim() || null,
      posted_at: action === "accept" ? now : null,
    })
    .eq("id", id)
    .eq("status", "submitted")
    .select("*")
    .single();
  if (error || !data) return { ok: false, status: 500, error: error?.message ?? "Could not save the review." };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: action === "accept" ? "cashier_cashup_accepted" : "cashier_cashup_returned", entityType: "cashier_cashup", entityId: id, after: { businessDate: cashup.businessDate, cashier: cashup.cashierName, variance: cashup.variance, note: note?.trim() || null } });
  return { ok: true, cashup: mapCashup(data as Record<string, unknown>) };
}

/** Everyone's cash-up figures for a day, to see who has and hasn't submitted. Managers and Accounts only. */
export async function hotelDay(service: SupabaseClient, tenantId: string, timeZone: string, businessDate: string) {
  const all = await shiftsForDay(service, tenantId, timeZone, businessDate, null);
  const byCashier = new Map<string, ShiftRow[]>();
  for (const s of all) byCashier.set(s.opened_by, [...(byCashier.get(s.opened_by) ?? []), s]);
  const summaries = await Promise.all([...byCashier.entries()].map(([id, shifts]) => buildCashupSummary(service, tenantId, timeZone, businessDate, id, shifts)));
  const submitted = await listCashups(service, tenantId, { from: businessDate, to: businessDate });
  return { summaries, submitted };
}
