import type { SupabaseClient } from "@supabase/supabase-js";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { getActiveCashFloatSession } from "@/lib/hms/folio";
import { eventMoneyTaken, eventReceiptsInSession } from "@/lib/hms/events/drawer";
import { expectedCardInFloat, expectedCashInFloat } from "@/lib/hms/folio-refunds";
import { recordAudit } from "@/lib/hms/audit";
import { verifyPersonalApproval } from "@/lib/hms/approvals";
import { alertShiftLeftOpen, alertVarianceFlagged } from "@/lib/hms/cashier/alerts";
import type { CashierAuth } from "@/lib/hms/cashier/auth";
import type { CashierSettings } from "@/lib/hms/cashier/settings";
import { checkVariance, countTotal } from "@/lib/hms/cashier/shared";
import { countsWholeDesk, deskTakings } from "@/lib/hms/shifts/desk-takings";
import { loadShiftSettings, openDeskDrawer } from "@/lib/hms/shifts/money-shift";
import { linkMoneyShiftClosed, linkMoneyShiftOpened } from "@/lib/hms/shifts/duty";

/*
 * Shifts. A shift is the hotel's existing cash float session (one open per person), extended with paid-ins,
 * paid-outs and cash drops, a count by denomination at close, a variance check and a review flag. A closed
 * shift is locked (the database refuses to change it); corrections are logged adjustments.
 */

export const round2 = (n: number) => Math.round(n * 100) / 100;

export type ShiftRow = {
  id: string;
  tenant_id: string;
  opened_by: string;
  opened_by_name: string | null;
  opened_at: string;
  opening_balance: number;
  closed_at: string | null;
  closed_by: string | null;
  closed_by_name: string | null;
  closing_balance: number | null;
  expected_balance: number | null;
  variance: number | null;
  variance_reason: string | null;
  review_status: "flagged" | "reviewed" | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  second_approver_name: string | null;
  notes: string | null;
  card_expected: number | null;
  card_reported: number | null;
  card_variance: number | null;
  transfer_expected: number | null;
  transfer_reported: number | null;
  non_cash_ticks: { card?: boolean; transfer?: boolean } | null;
  count_breakdown: { denominations: Record<string, number>; other: number } | null;
  carried_from_session_id: string | null;
  /** The front desk's shared drawer (when the hotel uses one), not one person's. */
  desk_drawer: boolean;
};

const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export function mapShift(row: Record<string, unknown>): ShiftRow {
  const o = (k: string) => (row[k] as number | string | null | undefined) ?? null;
  const num = (k: string) => (o(k) == null ? null : n(o(k)));
  return {
    id: row.id as string,
    tenant_id: row.tenant_id as string,
    opened_by: row.opened_by as string,
    opened_by_name: (row.opened_by_name as string | null) ?? null,
    opened_at: row.opened_at as string,
    opening_balance: n(row.opening_balance),
    closed_at: (row.closed_at as string | null) ?? null,
    closed_by: (row.closed_by as string | null) ?? null,
    closed_by_name: (row.closed_by_name as string | null) ?? null,
    closing_balance: num("closing_balance"),
    expected_balance: num("expected_balance"),
    variance: num("variance"),
    variance_reason: (row.variance_reason as string | null) ?? null,
    review_status: (row.review_status as ShiftRow["review_status"]) ?? null,
    reviewed_by_name: (row.reviewed_by_name as string | null) ?? null,
    reviewed_at: (row.reviewed_at as string | null) ?? null,
    second_approver_name: (row.second_approver_name as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    card_expected: num("card_expected"),
    card_reported: num("card_reported"),
    card_variance: num("card_variance"),
    transfer_expected: num("transfer_expected"),
    transfer_reported: num("transfer_reported"),
    non_cash_ticks: (row.non_cash_ticks as ShiftRow["non_cash_ticks"]) ?? null,
    count_breakdown: (row.count_breakdown as ShiftRow["count_breakdown"]) ?? null,
    carried_from_session_id: (row.carried_from_session_id as string | null) ?? null,
    desk_drawer: Boolean(row.desk_drawer),
  };
}

export { countTotal, checkVariance, type VarianceCheck } from "@/lib/hms/cashier/shared";

export async function getOpenShift(service: SupabaseClient, tenantId: string, userId: string): Promise<ShiftRow | null> {
  const row = await getActiveCashFloatSession(service, tenantId, userId);
  return row ? mapShift(row as Record<string, unknown>) : null;
}

export async function getShiftById(service: SupabaseClient, tenantId: string, id: string): Promise<ShiftRow | null> {
  const { data } = await service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  return data ? mapShift(data as Record<string, unknown>) : null;
}

/**
 * The last closed shift in the hotel: what the next cashier takes over. With `desk` (the front desk's shared
 * drawer) it is the last closed desk drawer, so a shift change at the desk hands that float on.
 */
export async function getHandover(service: SupabaseClient, tenantId: string, opts: { desk?: boolean } = {}) {
  let q = service
    .schema("hotel")
    .from("cash_float_sessions")
    .select("id,closed_at,closed_by_name,opened_by_name,closing_balance")
    .eq("tenant_id", tenantId)
    .not("closed_at", "is", null);
  if (opts.desk) q = q.eq("desk_drawer", true);
  const { data } = await q.order("closed_at", { ascending: false }).limit(1).maybeSingle();
  if (!data || data.closing_balance == null) return null;
  return {
    sessionId: data.id as string,
    closedAt: data.closed_at as string,
    closedByName: ((data.closed_by_name as string | null) ?? (data.opened_by_name as string | null)) || "the last cashier",
    amount: n(data.closing_balance),
  };
}

export type ShiftEvent = { id: string; kind: "paid_in" | "paid_out" | "drop"; amount: number; reason: string; created_by_name: string | null; approved_by_name: string | null; created_at: string };

export async function listShiftEvents(service: SupabaseClient, tenantId: string, shiftId: string): Promise<ShiftEvent[]> {
  const { data, error } = await service.schema("hotel").from("cashier_shift_events").select("id,kind,amount,reason,created_by_name,approved_by_name,created_at").eq("tenant_id", tenantId).eq("shift_id", shiftId).order("created_at", { ascending: true });
  if (error) return [];
  return (data ?? []).map((e) => ({ ...(e as Omit<ShiftEvent, "amount">), amount: n(e.amount) }));
}

export type ShiftFigures = {
  shift: ShiftRow;
  cash: { opening: number; fromGuests: number; paidIn: number; paidOut: number; drops: number; expected: number };
  card: { total: number };
  transfer: { total: number };
  changeGiven: number;
  receipts: number;
  voidedReceipts: number;
  events: ShiftEvent[];
};

/**
 * Bank transfers recorded by the person since the shift opened (or up to when it closed). The desk's shared
 * drawer also counts those recorded at the desk by people with no shift of their own.
 */
export async function expectedTransferInShift(service: SupabaseClient, shift: Pick<ShiftRow, "tenant_id" | "opened_by" | "opened_at" | "closed_at"> & { id?: string; desk_drawer?: boolean }): Promise<number> {
  const until = shift.closed_at ?? new Date(Date.now() + 60_000).toISOString();
  const wholeDesk = countsWholeDesk(shift);
  let q = service
    .schema("hotel")
    .from("folio_transactions")
    .select("amount,posted_by,created_at,metadata")
    .eq("tenant_id", shift.tenant_id)
    .eq("kind", "payment")
    .eq("method", "transfer")
    .is("voided_at", null)
    .gte("created_at", shift.opened_at)
    .lt("created_at", until);
  if (!wholeDesk) q = q.eq("posted_by", shift.opened_by);
  const [{ data }, events, atDesk] = await Promise.all([
    q,
    eventMoneyTaken(service, { tenantId: shift.tenant_id, method: "transfer", userId: shift.opened_by, from: shift.opened_at, until }),
    wholeDesk ? deskTakings(service, shift, until) : null,
  ]);
  const mine = (data ?? []).filter((l) => !atDesk || atDesk({ by: l.posted_by, at: l.created_at, shiftId: (l.metadata as { shift_id?: string } | null)?.shift_id }));
  return round2(mine.reduce((s, l) => s + Math.abs(n(l.amount)), 0) + events.taken);
}

export async function shiftFigures(service: SupabaseClient, shift: ShiftRow): Promise<ShiftFigures> {
  const until = shift.closed_at ?? new Date(Date.now() + 60_000).toISOString();
  const [expectedNow, events, card, transfer, receipts, eventReceipts] = await Promise.all([
    expectedCashInFloat(service, { id: shift.id, opening_balance: shift.opening_balance }),
    listShiftEvents(service, shift.tenant_id, shift.id),
    expectedCardInFloat(service, shift, until),
    expectedTransferInShift(service, shift),
    service.schema("hotel").from("cashier_receipts").select("tendered,change_given,voided_at,method").eq("tenant_id", shift.tenant_id).eq("shift_id", shift.id),
    eventReceiptsInSession(service, shift.id),
  ]);
  const sum = (k: ShiftEvent["kind"]) => round2(events.filter((e) => e.kind === k).reduce((s, e) => s + e.amount, 0));
  const paidIn = sum("paid_in");
  const paidOut = sum("paid_out");
  const drops = sum("drop");
  // What the guests' cash did to the drawer, worked out from the one expected figure so the two can never disagree.
  const fromGuests = round2(expectedNow - shift.opening_balance - paidIn + paidOut + drops);
  const live = (receipts.data ?? []).filter((r) => !r.voided_at);
  return {
    shift,
    cash: { opening: shift.opening_balance, fromGuests, paidIn, paidOut, drops, expected: expectedNow },
    card: { total: card.total },
    transfer: { total: transfer },
    changeGiven: round2(live.filter((r) => r.method === "cash").reduce((s, r) => s + n(r.change_given), 0)),
    receipts: live.length + eventReceipts.live,
    voidedReceipts: (receipts.data ?? []).length - live.length + eventReceipts.cancelled,
    events,
  };
}

export type OpenShiftResult = { ok: true; shift: ShiftRow } | { ok: false; error: string; status: number };

/**
 * Opens the caller's money shift. `place: "desk"` with the hotel's "shared drawer at the desk" on opens the desk's
 * one drawer: refused while someone else has it open (they count and close it first, then it is handed over).
 */
export async function openShift(auth: CashierAuth, input: { openingBalance: number; carriedFromSessionId?: string | null; place?: "desk" | "cashier" | "events" }): Promise<OpenShiftResult> {
  if (await getOpenShift(auth.service, auth.tenant.id, auth.user.id)) return { ok: false, status: 409, error: "You already have a shift open. Close it before you open another." };
  const opening = round2(input.openingBalance);
  if (!(opening >= 0)) return { ok: false, status: 400, error: "The opening float can't be negative." };
  let deskDrawer = false;
  if (input.place === "desk" && (await loadShiftSettings(auth.service, auth.tenant.id)).sharedDeskDrawer) {
    const holder = await openDeskDrawer(auth.service, auth.tenant.id);
    if (holder) {
      const who = (holder.opened_by_name as string | null) ?? "Someone";
      return { ok: false, status: 409, error: `${who} has the desk drawer open. Payments you take go into it. To take the drawer over, ${who} counts it and ends their shift first.` };
    }
    deskDrawer = true;
  }
  const { data, error } = await auth.service
    .schema("hotel")
    .from("cash_float_sessions")
    .insert({ tenant_id: auth.tenant.id, opened_by: auth.user.id, opening_balance: opening, carried_from_session_id: input.carriedFromSessionId ?? null, ...(deskDrawer ? { desk_drawer: true } : {}) })
    .select("*")
    .single();
  if (error || !data) {
    if (error?.code === "23505") return { ok: false, status: 409, error: deskDrawer ? "Someone else has just opened the desk drawer." : "You already have a shift open." };
    return { ok: false, status: 500, error: error?.message ?? "Could not open the shift." };
  }
  // The money shift is also the person's duty shift (who's on, handover note).
  await linkMoneyShiftOpened(auth.service, { tenantId: auth.tenant.id, userId: auth.user.id, userName: auth.actor.name, cashSessionId: data.id as string, department: input.place === "desk" ? "frontdesk" : (input.place ?? "cashier") });
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_shift_opened", entityType: "cash_float_session", entityId: data.id as string, after: { openingBalance: opening, carriedFrom: input.carriedFromSessionId ?? null, deskDrawer } });
  return { ok: true, shift: mapShift(data as Record<string, unknown>) };
}

export async function addShiftEvent(
  auth: CashierAuth,
  input: { kind: ShiftEvent["kind"]; amount: number; reason: string },
): Promise<{ ok: true; figures: ShiftFigures } | { ok: false; error: string; status: number }> {
  const shift = await getOpenShift(auth.service, auth.tenant.id, auth.user.id);
  if (!shift) return { ok: false, status: 409, error: "Open your shift first." };
  const amount = round2(input.amount);
  if (!(amount > 0)) return { ok: false, status: 400, error: "Enter an amount above zero." };
  if (!input.reason.trim()) return { ok: false, status: 400, error: input.kind === "paid_in" ? "Say where the money came from." : input.kind === "paid_out" ? "Say what the money was paid out for." : "Say where the drop went (for example, the safe)." };
  if (input.kind !== "paid_in") {
    const figures = await shiftFigures(auth.service, shift);
    if (amount > figures.cash.expected + 0.005) return { ok: false, status: 400, error: `There is only ${figures.cash.expected.toLocaleString("en-NG", { minimumFractionDigits: 2 })} in the drawer, so ${input.kind === "drop" ? "that much can't be dropped" : "that much can't be paid out"}.` };
  }
  const { data, error } = await auth.service
    .schema("hotel")
    .from("cashier_shift_events")
    .insert({ tenant_id: auth.tenant.id, shift_id: shift.id, kind: input.kind, amount, reason: input.reason.trim().slice(0, 200), created_by: auth.user.id, created_by_name: auth.actor.name })
    .select("id")
    .single();
  if (error || !data) return { ok: false, status: 500, error: error?.message ?? "Could not record that." };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: `cashier_${input.kind}`, entityType: "cashier_shift_event", entityId: data.id as string, after: { shiftId: shift.id, amount, reason: input.reason.trim() } });
  return { ok: true, figures: await shiftFigures(auth.service, shift) };
}

export type CloseInput = {
  /** Another person's shift, closed by a manager. Left out, the caller's own shift. */
  shiftId?: string;
  denominations: Record<string, number>;
  other?: number;
  cardReported?: number | null;
  transferReported?: number | null;
  tickCard?: boolean;
  tickTransfer?: boolean;
  varianceReason?: string;
  notes?: string;
  /** A second person's PIN, when the hotel needs one to close. */
  secondApproverPin?: string;
};

export type CloseResult =
  | { ok: true; shift: ShiftRow; counted: number; expected: number; variance: number; flagged: boolean }
  | { ok: false; error: string; status: number; needsReason?: boolean; needsSecondApprover?: boolean };

export async function closeShift(auth: CashierAuth, settings: CashierSettings, input: CloseInput, otherPersonApprover: { userId: string | null; name: string } | null): Promise<CloseResult> {
  const target = input.shiftId ? await getShiftById(auth.service, auth.tenant.id, input.shiftId) : await getOpenShift(auth.service, auth.tenant.id, auth.user.id);
  if (!target) return { ok: false, status: 404, error: input.shiftId ? "That shift wasn't found." : "You have no shift open." };
  if (target.closed_at) return { ok: false, status: 409, error: "That shift is already closed." };

  const counted = countTotal(input.denominations, input.other ?? 0);
  const figures = await shiftFigures(auth.service, target);
  const check = checkVariance(counted, figures.cash.expected, settings.varianceTolerance);
  if (check.needsReason && !input.varianceReason?.trim()) {
    return { ok: false, status: 400, needsReason: true, error: `The count is ${check.variance < 0 ? "short" : "over"} by ${Math.abs(check.variance).toLocaleString("en-NG", { minimumFractionDigits: 2 })}, more than the hotel allows. Say why before you close.` };
  }

  // A second person must see the close when the hotel asks for it. It has to be someone other than the closer.
  let second: { userId: string; name: string } | null = null;
  if (settings.closeNeedsSecondApprover) {
    if (!input.secondApproverPin?.trim()) return { ok: false, status: 403, needsSecondApprover: true, error: "A second person has to approve the close. Ask a manager to key in their PIN." };
    second = await verifyPersonalApproval(auth.service, auth.tenant.id, input.secondApproverPin);
    if (!second) return { ok: false, status: 403, needsSecondApprover: true, error: "That PIN isn't a manager's, or it is your own." };
  }

  const now = new Date().toISOString();
  const cardExpected = figures.card.total;
  const transferExpected = figures.transfer.total;
  const flagged = check.needsReason;
  const { error } = await auth.service
    .schema("hotel")
    .from("cash_float_sessions")
    .update({
      closed_at: now,
      closed_by: auth.user.id,
      closing_balance: counted,
      expected_balance: figures.cash.expected,
      variance: check.variance,
      variance_reason: input.varianceReason?.trim() || null,
      count_breakdown: { denominations: input.denominations, other: round2(n(input.other)) },
      card_expected: cardExpected,
      card_reported: input.cardReported ?? null,
      card_variance: input.cardReported != null ? round2(input.cardReported - cardExpected) : null,
      transfer_expected: transferExpected,
      transfer_reported: input.transferReported ?? null,
      non_cash_ticks: { card: Boolean(input.tickCard), transfer: Boolean(input.tickTransfer) },
      notes: input.notes?.trim() || null,
      review_status: flagged ? "flagged" : null,
      second_approver_id: second?.userId ?? null,
      second_approver_name: second?.name ?? null,
    })
    .eq("id", target.id)
    .is("closed_at", null);
  if (error) return { ok: false, status: 500, error: error.message };

  await recordAudit(auth.service, {
    tenantId: auth.tenant.id,
    action: "cashier_shift_closed",
    entityType: "cash_float_session",
    entityId: target.id,
    after: {
      expected: figures.cash.expected,
      counted,
      variance: check.variance,
      flagged,
      reason: input.varianceReason?.trim() || null,
      closedForOther: target.opened_by !== auth.user.id,
      approvedBy: otherPersonApprover?.name ?? null,
      secondApprover: second?.name ?? null,
    },
  });
  await linkMoneyShiftClosed(auth.service, { tenantId: auth.tenant.id, cashSessionId: target.id, by: { userId: auth.user.id, name: auth.actor.name }, note: input.notes });
  if (flagged) {
    await alertVarianceFlagged({ tenantId: auth.tenant.id, shiftId: target.id, cashierId: target.opened_by, cashierName: target.opened_by_name ?? "A cashier", variance: check.variance, reason: input.varianceReason?.trim() ?? "" });
  }
  const closed = await getShiftById(auth.service, auth.tenant.id, target.id);
  return { ok: true, shift: closed ?? target, counted, expected: figures.cash.expected, variance: check.variance, flagged };
}

/** A manager marks a flagged shift as looked at. */
export async function reviewShift(auth: CashierAuth, shiftId: string, note?: string): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const shift = await getShiftById(auth.service, auth.tenant.id, shiftId);
  if (!shift || !shift.closed_at) return { ok: false, status: 404, error: "That closed shift wasn't found." };
  const { error } = await auth.service
    .schema("hotel")
    .from("cash_float_sessions")
    .update({ review_status: "reviewed", reviewed_by: auth.user.id, reviewed_by_name: auth.actor.name, reviewed_at: new Date().toISOString() })
    .eq("id", shiftId);
  if (error) return { ok: false, status: 500, error: error.message };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_shift_reviewed", entityType: "cash_float_session", entityId: shiftId, after: { variance: shift.variance, note: note?.trim() || null } });
  return { ok: true };
}

export type Adjustment = { id: string; shift_id: string; amount: number; reason: string; created_by_name: string | null; approved_by_name: string | null; created_at: string };

export async function listAdjustments(service: SupabaseClient, tenantId: string, shiftIds: string[]): Promise<Adjustment[]> {
  if (shiftIds.length === 0) return [];
  const { data, error } = await service.schema("hotel").from("cashier_adjustments").select("id,shift_id,amount,reason,created_by_name,approved_by_name,created_at").eq("tenant_id", tenantId).in("shift_id", shiftIds).order("created_at", { ascending: false });
  if (error) return [];
  return (data ?? []).map((a) => ({ ...(a as Omit<Adjustment, "amount">), amount: n(a.amount) }));
}

/** A correction to a closed shift: signed, with a reason, approved, never an edit of the shift itself. */
export async function addAdjustment(auth: CashierAuth, input: { shiftId: string; amount: number; reason: string }, approver: { userId: string | null; name: string } | null): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const shift = await getShiftById(auth.service, auth.tenant.id, input.shiftId);
  if (!shift?.closed_at) return { ok: false, status: 404, error: "Only a closed shift can be adjusted." };
  const amount = round2(input.amount);
  if (!amount) return { ok: false, status: 400, error: "Enter the amount of the correction (plus or minus)." };
  if (!input.reason.trim()) return { ok: false, status: 400, error: "Say why the shift is being corrected." };
  const { data, error } = await auth.service
    .schema("hotel")
    .from("cashier_adjustments")
    .insert({ tenant_id: auth.tenant.id, shift_id: shift.id, amount, reason: input.reason.trim().slice(0, 300), created_by: auth.user.id, created_by_name: auth.actor.name, approved_by: approver?.userId ?? null, approved_by_name: approver?.name ?? auth.actor.name })
    .select("id")
    .single();
  if (error || !data) return { ok: false, status: 500, error: error?.message ?? "Could not record the adjustment." };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_shift_adjusted", entityType: "cashier_adjustment", entityId: data.id as string, after: { shiftId: shift.id, amount, reason: input.reason.trim() } });
  return { ok: true };
}

/** Shifts opened before this moment and still open: the "left open from yesterday" list. */
export async function staleOpenShifts(service: SupabaseClient, tenantId: string, before: string, userId: string | null): Promise<ShiftRow[]> {
  let q = service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", tenantId).is("closed_at", null).lt("opened_at", before).order("opened_at", { ascending: true });
  if (userId) q = q.eq("opened_by", userId);
  const { data } = await q;
  return (data ?? []).map((r) => mapShift(r as Record<string, unknown>));
}

/** Raises the alert for each stale shift (once every twelve hours each). Called when the Cashier home is opened. */
export async function alertStaleShifts(service: SupabaseClient, tenantId: string, stale: ShiftRow[]) {
  if (!stale.length) return;
  const timeZone = await getHotelTimeZone(service, tenantId);
  for (const s of stale) {
    await alertShiftLeftOpen({ tenantId, shiftId: s.id, cashierId: s.opened_by, cashierName: s.opened_by_name ?? "A cashier", openedAt: s.opened_at, timeZone });
  }
}
