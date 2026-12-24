import type { SupabaseClient } from "@supabase/supabase-js";
import { createAccount, getAccountIdByCode, type AccountType } from "@/lib/hms/chart-of-accounts";
import { createCustomerInvoice } from "@/lib/hms/customer-invoices";
import { postJournalEntry, reverseJournalEntry } from "@/lib/hms/journal-entries";
import { lookupActorSnapshot } from "@/lib/hms/audit";
import { postingDate } from "@/lib/hms/business-date";
import { EventError, check, hotelDb } from "@/lib/hms/events/spaces";
import { eventDate, getEvent, logEvent, patchEvent, releaseHall, tellWaiting, todayFor, type EventCtx } from "@/lib/hms/events/bookings";
import { eventMoney, loadEvents, mapPayment, type EventDetail, type EventInspection, type EventRecord } from "@/lib/hms/events/load";
import { cancelSettlement, eventCode, isLiveStage, isOpenStage, nairaEvent, paymentTotals, roundMoney, settleFee, splitRevenue, taxPart } from "@/lib/hms/events/shared";

/*
 * Event money: payments, refunds, the caution fee, cancelling and closing.
 * It must not import payment-confirmation.ts, which imports this file. Asking Accounts to confirm a payment is done in the API route.
 */

// ---------------------------------------------------------------- the books

const ACCOUNTS = {
  cash: ["1000", "Cash", "asset"],
  transfer: ["1010", "Bank", "asset"],
  pos: ["1020", "Card & POS Clearing", "asset"],
  receivable: ["1100", "Accounts Receivable", "asset"],
  taxes: ["2200", "Taxes Payable", "liability"],
  deposits: ["2310", "Event Deposits", "liability"],
  caution: ["2320", "Event Caution Fees", "liability"],
  food: ["4110", "Event Food & Beverage Revenue", "revenue"],
  hall: ["4210", "Hall & Event Revenue", "revenue"],
} as const satisfies Record<string, readonly [string, string, AccountType]>;
type AccountKey = keyof typeof ACCOUNTS;

async function accountId(db: SupabaseClient, tenantId: string, key: AccountKey): Promise<string> {
  const [code, name, type] = ACCOUNTS[key];
  const found = await getAccountIdByCode(db, tenantId, code);
  if (found) return found;
  const made = await createAccount(db, { tenantId, code, name, type });
  if (made.ok) return made.id;
  // Someone may have added it at the same moment. If it is there but switched off, Accounts must decide.
  const again = await getAccountIdByCode(db, tenantId, code);
  if (again) return again;
  throw new EventError(`Account ${code} ${name} is switched off or couldn't be added. Ask Accounts to switch it on.`, 409);
}

/** Amounts by account: above zero is a debit, below zero is a credit. Zero lines are left out. */
async function post(ctx: Pick<EventCtx, "db" | "tenantId">, userId: string, memo: string, reference: string, amounts: Partial<Record<AccountKey, number>>): Promise<string | null> {
  const used = (Object.entries(amounts) as [AccountKey, number][]).map(([k, v]) => [k, roundMoney(v)] as const).filter(([, v]) => v !== 0);
  if (!used.length) return null;
  const lines = [];
  for (const [key, v] of used) lines.push({ accountId: await accountId(ctx.db, ctx.tenantId, key), department: "Events", description: memo, debit: v > 0 ? v : 0, credit: v < 0 ? -v : 0 });
  const r = await postJournalEntry(ctx.db, { tenantId: ctx.tenantId, entryDate: await postingDate(ctx.db, ctx.tenantId), memo, reference, createdBy: userId, lines });
  if (!r.ok) throw new EventError(`This couldn't be written to the books: ${r.error}`, 409);
  return r.id;
}

const who = (ctx: EventCtx) => {
  if (!ctx.user) throw new EventError("Sign in first.", 401);
  return ctx.user;
};

// ---------------------------------------------------------------- payments

export type PaymentInput = { kind: "bill" | "caution"; method: "cash" | "pos" | "transfer"; amount: number; reference: string; requestId: string; cashSessionId: string };

/** The rules for taking money, checked before Accounts is asked to confirm it. */
export function paymentProblem(ctx: EventCtx, e: EventRecord, p: Pick<PaymentInput, "kind" | "amount">): string | null {
  if (!isOpenStage(e.stage) && !isLiveStage(e.stage)) return `This event is ${e.stage}, so money can't be taken for it.`;
  const m = eventMoney(e, todayFor(ctx));
  if (!(p.amount > 0)) return "Type an amount above zero.";
  if (p.kind === "bill" && p.amount > m.owed + 0.001) return m.owed > 0 ? `Only ${nairaEvent(m.owed)} is left to pay.` : "Nothing is left to pay on this event.";
  return null;
}

type MoneyRow = { kind: "bill" | "caution"; direction: "in" | "out" | "kept"; method: "cash" | "pos" | "transfer" | null; amount: number; taxPosted: number; reference?: string; reason?: string; photos?: string[]; cashSessionId?: string | null; requestId?: string; approver?: { id: string | null; name: string } | null };

/** Saves the row first, then the books. If the books refuse it, the row goes too, so the two never disagree. */
/** Two people can pass the rules at the same moment. Read again after saving: true when the money no longer adds up. */
async function overdrawn(ctx: EventCtx, eventId: string, row: Pick<MoneyRow, "kind" | "direction">): Promise<boolean> {
  const e = await getEvent(ctx, eventId);
  const m = eventMoney(e, todayFor(ctx));
  if (row.kind === "caution") return m.cautionHeld < 0;
  if (row.direction === "in") return m.credit > 0;
  return isOpenStage(e.stage) || e.stage === "lost" ? m.paid < 0 : m.owed > 0;
}

async function saveMoney(ctx: EventCtx, e: EventRecord, row: MoneyRow, memo: string, amounts: Partial<Record<AccountKey, number>>): Promise<{ id: string; receiptNumber: number | null; repeated: boolean }> {
  const h = hotelDb(ctx.db);
  const user = who(ctx);
  if (row.requestId) {
    const { data: before } = await h.from("event_payments").select("id,receipt_number").eq("tenant_id", ctx.tenantId).eq("request_id", row.requestId).maybeSingle();
    if (before) return { id: before.id as string, receiptNumber: before.receipt_number as number | null, repeated: true };
  }
  let receipt: number | null = null;
  if (row.direction !== "kept") {
    const { data, error } = await h.rpc("event_next_number", { p_tenant_id: ctx.tenantId, p_kind: "receipt" });
    check(error);
    receipt = data as number;
  }
  const { data, error } = await h.from("event_payments").insert({
    tenant_id: ctx.tenantId, event_id: e.id, kind: row.kind, direction: row.direction, method: row.method, amount: row.amount, tax_posted: row.taxPosted, reference: row.reference?.trim() || null,
    receipt_number: receipt, cash_session_id: row.cashSessionId ?? null, reason: row.reason?.trim() || null, photos: row.photos ?? [], approved_by: row.approver?.id ?? null, approved_name: row.approver?.name ?? null,
    recorded_by: user.id, recorded_by_name: user.name, request_id: row.requestId ?? null,
  }).select("id").single();
  if (error?.code === "23505") throw new EventError("This payment is already being saved. Reload the page to see it.", 409);
  check(error);
  const id = (data as { id: string }).id;
  try {
    if (await overdrawn(ctx, e.id, row)) throw new EventError("Someone else recorded money on this event at the same moment, so this was not saved. Reload the page, check the amounts and try again.", 409);
    const journal = await post(ctx, user.id, memo, e.code, amounts);
    check((await h.from("event_payments").update({ journal_entry_id: journal }).eq("id", id)).error);
  } catch (err) {
    await h.from("event_payments").delete().eq("tenant_id", ctx.tenantId).eq("id", id);
    throw err;
  }
  return { id, receiptNumber: receipt, repeated: false };
}

export async function recordPayment(ctx: EventCtx, eventId: string, p: PaymentInput): Promise<{ id: string; receiptNumber: number | null; repeated: boolean }> {
  const e = await getEvent(ctx, eventId);
  // The same payment sent twice (a slow network) is answered with the first one.
  const { data: before } = await hotelDb(ctx.db).from("event_payments").select("id,receipt_number").eq("tenant_id", ctx.tenantId).eq("request_id", p.requestId).maybeSingle();
  if (before) return { id: before.id as string, receiptNumber: before.receipt_number as number | null, repeated: true };
  const problem = paymentProblem(ctx, e, p);
  if (problem) throw new EventError(problem, 409);
  const amount = roundMoney(p.amount);
  const tax = p.kind === "bill" && e.terms.charges.taxTiming === "payment" ? taxPart(amount, eventMoney(e, todayFor(ctx)).totals) : 0;
  const saved = await saveMoney(
    ctx, e, { kind: p.kind, direction: "in", method: p.method, amount, taxPosted: tax, reference: p.reference, cashSessionId: p.cashSessionId, requestId: p.requestId },
    `${p.kind === "bill" ? "Payment" : "Caution fee"} for ${e.code} ${e.customerName}`,
    p.kind === "bill" ? { [p.method]: amount, deposits: -(amount - tax), taxes: -tax } : { [p.method]: amount, caution: -amount },
  );
  if (!saved.repeated) await logEvent(ctx, e, { action: p.kind === "bill" ? "payment" : "caution_taken", detail: `${p.kind === "bill" ? "Payment" : "Caution fee"} of ${nairaEvent(amount)} received.`, after: { method: p.method, reference: p.reference } });
  return saved;
}

/** Tax still counted for the money the hotel is holding (only when tax is counted as money comes in). */
const heldTax = (e: EventRecord) => roundMoney(paymentTotals(e.payments).taxPosted - (e.stage === "cancelled" ? e.closeTotals?.taxKept ?? 0 : 0));

/** What can be given back now: everything before confirming, only the extra after it, and what is left after a cancellation. */
export function refundable(e: EventRecord, today: string): { bill: number; caution: number } {
  const m = eventMoney(e, today);
  if (e.stage === "closed") return { bill: 0, caution: 0 };
  return { bill: isOpenStage(e.stage) || e.stage === "lost" ? m.paid : m.credit, caution: m.cautionHeld };
}

export async function refund(ctx: EventCtx, eventId: string, p: { kind: "bill" | "caution"; method: "cash" | "pos" | "transfer"; amount: number; reference: string; reason: string; requestId: string; cashSessionId: string }, pin?: string): Promise<{ id: string; receiptNumber: number | null; repeated?: boolean }> {
  const e = await getEvent(ctx, eventId);
  const amount = roundMoney(p.amount);
  const most = refundable(e, todayFor(ctx))[p.kind];
  const { data: before } = await hotelDb(ctx.db).from("event_payments").select("id,receipt_number").eq("tenant_id", ctx.tenantId).eq("request_id", p.requestId).maybeSingle();
  if (before) return { id: before.id as string, receiptNumber: before.receipt_number as number | null, repeated: true };
  if (!(amount > 0)) throw new EventError("Type an amount above zero.");
  if (amount > most + 0.001) throw new EventError(most > 0 ? `Only ${nairaEvent(most)} can be given back.` : "There is nothing to give back.", 409);
  await noPending(ctx, e, "giving money back");
  const by = await ctx.approve("refund", pin);
  const tax = p.kind === "bill" && most > 0 ? (amount >= most && e.stage !== "confirmed" && !isLiveStage(e.stage) ? heldTax(e) : roundMoney((heldTax(e) * amount) / Math.max(e.stage === "cancelled" ? most : eventMoney(e, todayFor(ctx)).paid, amount))) : 0;
  const saved = await saveMoney(
    ctx, e, { kind: p.kind, direction: "out", method: p.method, amount, taxPosted: tax, reference: p.reference, reason: p.reason, cashSessionId: p.cashSessionId, requestId: p.requestId, approver: by },
    `${p.kind === "bill" ? "Refund" : "Caution fee returned"} for ${e.code} ${e.customerName}`,
    p.kind === "bill" ? { deposits: amount - tax, taxes: tax, [p.method]: -amount } : { caution: amount, [p.method]: -amount },
  );
  await logEvent(ctx, e, { action: p.kind === "bill" ? "refund" : "caution_returned", detail: `${nairaEvent(amount)} given back${p.reason.trim() ? `: ${p.reason.trim()}` : ""}.`, approvedName: by.name });
  return saved;
}

/** A payment typed by mistake. The row stays, marked reversed, and the books get the opposite entry. */
export async function reversePayment(ctx: EventCtx, eventId: string, paymentId: string, reason: string, pin?: string): Promise<void> {
  const e = await getEvent(ctx, eventId);
  const user = who(ctx);
  const p = e.payments.find((x) => x.id === paymentId);
  if (!p) throw new EventError("That payment was not found.", 404);
  if (e.stage === "closed" || ((e.stage === "cancelled" || e.stage === "lost") && p.direction === "in")) throw new EventError("The event has ended, so this payment can't be reversed.", 409);
  if (p.status !== "recorded") throw new EventError("This payment is already reversed or rejected.", 409);
  if (!reason.trim()) throw new EventError("Say why the payment is reversed.");
  const h = hotelDb(ctx.db);
  if (p.method === "cash") {
    const { data: row } = await h.from("event_payments").select("cash_session_id").eq("id", p.id).single();
    const { data: shift } = row?.cash_session_id ? await h.from("cash_float_sessions").select("closed_at").eq("id", row.cash_session_id as string).maybeSingle() : { data: null };
    if (!shift || shift.closed_at) throw new EventError("The shift that took this cash is closed and counted. Record a refund instead.", 409);
  }
  if (p.kind === "caution" && p.direction === "in" && paymentTotals(e.payments).cautionHeld < p.amount) throw new EventError("Part of this caution fee was already returned or kept.", 409);
  const by = await ctx.approve("void", pin);
  const { data, error } = await h.from("event_payments").update({ status: "reversed", reason: reason.trim(), approved_by: by.id, approved_name: by.name }).eq("tenant_id", ctx.tenantId).eq("id", p.id).eq("status", "recorded").select("id");
  check(error);
  if (!data?.length) throw new EventError("This payment has just been changed by someone else.", 409);
  if (p.journalEntryId) {
    const r = await reverseJournalEntry(ctx.db, { tenantId: ctx.tenantId, journalEntryId: p.journalEntryId, actorUserId: user.id, memo: `${e.code} payment reversed: ${reason.trim()}` });
    if (!r.ok) {
      await h.from("event_payments").update({ status: "recorded", reason: p.reason, approved_by: null, approved_name: p.approvedName }).eq("id", p.id);
      throw new EventError(`This couldn't be written to the books: ${r.error}`, 409);
    }
    await h.from("event_payments").update({ reversal_journal_id: r.id }).eq("id", p.id);
  }
  await settleConfirmations(ctx, [p.id]);
  await logEvent(ctx, e, { action: "payment_reversed", detail: `${nairaEvent(p.amount)} reversed: ${reason.trim()}.`, approvedName: by.name });
}

/** Accounts said the money never came. Called from the confirmations screen, so it takes no event context. */
export async function rejectEventPayment(db: SupabaseClient, p: { tenantId: string; paymentId: string; userId: string; reason: string | null }): Promise<boolean> {
  const h = hotelDb(db);
  const { data: row, error: readError } = await h.from("event_payments").select("*").eq("tenant_id", p.tenantId).eq("id", p.paymentId).maybeSingle();
  check(readError);
  if (!row || row.status !== "recorded") return false;
  const pay = mapPayment(row);
  const [e] = await loadEvents(db, p.tenantId, { ids: [row.event_id as string] });
  // A booking can't be closed or cancelled while a payment waits, so a late change of mind has to be put right by Accounts.
  if (!e || e.stage === "closed" || e.stage === "cancelled") return false;
  const { data: moved, error: moveError } = await h.from("event_payments").update({ status: "rejected", reason: p.reason?.trim() || "Accounts did not find this money" }).eq("id", pay.id).eq("status", "recorded").select("id");
  check(moveError);
  if (!moved?.length) return false;
  if (pay.journalEntryId) {
    const r = await reverseJournalEntry(db, { tenantId: p.tenantId, journalEntryId: pay.journalEntryId, actorUserId: p.userId, memo: `${eventCode(e.number)} payment rejected by Accounts` });
    if (!r.ok) {
      await h.from("event_payments").update({ status: "recorded", reason: pay.reason }).eq("id", pay.id);
      throw new EventError(`This couldn't be written to the books: ${r.error}`, 409);
    }
    await h.from("event_payments").update({ reversal_journal_id: r.id }).eq("id", pay.id);
  }
  const actor = await lookupActorSnapshot(db, p.tenantId, p.userId);
  await h.from("event_log").insert({ tenant_id: p.tenantId, event_id: e.id, user_id: p.userId, user_name: actor.name ?? "Accounts", action: "payment_rejected", detail: `Accounts rejected ${nairaEvent(pay.amount)}. It no longer counts as paid.` });
  return true;
}

async function noPending(ctx: EventCtx, e: EventRecord, doing: string): Promise<void> {
  const ids = e.payments.filter((p) => p.status === "recorded" && p.direction === "in").map((p) => p.id);
  if (!ids.length) return;
  const { data } = await hotelDb(ctx.db).from("payment_confirmations").select("id,amount").eq("tenant_id", ctx.tenantId).eq("source", "event_payment").in("source_id", ids).in("state", ["awaiting", "pending_fallback"]);
  if (data?.length) throw new EventError(`Accounts has not yet confirmed ${nairaEvent(data.reduce((s, r) => s + Number(r.amount), 0))}. That must be answered before ${doing}.`, 409);
}
async function settleConfirmations(ctx: EventCtx, paymentIds: string[]): Promise<void> {
  if (!paymentIds.length) return;
  await hotelDb(ctx.db).from("payment_confirmations").update({ settled_at: new Date().toISOString(), settled_by: ctx.user?.id ?? null }).eq("tenant_id", ctx.tenantId).eq("source", "event_payment").in("source_id", paymentIds).eq("state", "rejected").is("settled_at", null);
}

// ---------------------------------------------------------------- hall check and damage

export async function saveInspection(ctx: EventCtx, eventId: string, p: { state: "good" | "damaged"; note: string; before: string[]; after: string[] }): Promise<void> {
  const e = await getEvent(ctx, eventId);
  if (e.stage !== "finished" && e.stage !== "in_progress" && e.stage !== "confirmed") throw new EventError("The hall is checked around the event itself.", 409);
  if (p.state === "damaged" && !p.note.trim()) throw new EventError("Say what is damaged.");
  const inspection: EventInspection = { ...p, note: p.note.trim(), byName: who(ctx).name, at: new Date().toISOString() };
  await patchEvent(ctx, eventId, { inspection });
  await logEvent(ctx, e, { action: "inspected", detail: p.state === "good" ? "The hall was checked and is in good order." : `The hall was checked. Damage: ${p.note.trim()}` });
}

/** Damage comes out of the caution fee first. Anything it does not cover goes on the bill. */
export async function chargeDamage(ctx: EventCtx, eventId: string, p: { amount: number; reason: string; photos: string[] }): Promise<{ kept: number; billed: number }> {
  const e = await getEvent(ctx, eventId);
  if (e.stage !== "in_progress" && e.stage !== "finished") throw new EventError("Damage is charged during or after the event, before it is closed.", 409);
  const amount = roundMoney(p.amount);
  if (!(amount > 0)) throw new EventError("Type an amount above zero.");
  if (!p.reason.trim()) throw new EventError("Say what was damaged.");
  if (!p.photos.length) throw new EventError("Add at least one photo of the damage.");
  const kept = Math.min(amount, eventMoney(e, todayFor(ctx)).cautionHeld);
  const billed = roundMoney(amount - kept);
  if (kept > 0) await saveMoney(ctx, e, { kind: "caution", direction: "kept", method: null, amount: kept, taxPosted: 0, reason: p.reason, photos: p.photos }, `Caution fee kept for damage, ${e.code}`, { caution: kept, hall: -kept });
  if (billed > 0) {
    check((await hotelDb(ctx.db).from("event_lines").insert({ tenant_id: ctx.tenantId, event_id: eventId, kind: "damage", revenue: "hall", description: `Damage: ${p.reason.trim()}`, unit: "each", quantity: 1, unit_price: billed, photos: p.photos, added_on_day: true, created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null })).error);
  }
  await logEvent(ctx, e, { action: "damage", detail: `Damage of ${nairaEvent(amount)}: ${p.reason.trim()}. ${nairaEvent(kept)} from the caution fee, ${nairaEvent(billed)} on the bill.` });
  return { kept, billed };
}

// ---------------------------------------------------------------- invoices, cancelling and closing

async function invoiceFor(ctx: EventCtx, e: EventRecord, customerId: string, amount: number, tax: number): Promise<string> {
  const [revenueAccountId, arAccountId, invoiceDate] = await Promise.all([accountId(ctx.db, ctx.tenantId, "hall"), accountId(ctx.db, ctx.tenantId, "receivable"), postingDate(ctx.db, ctx.tenantId)]);
  // The close or the cancellation has already posted this money, so the invoice must not post it again.
  const r = await createCustomerInvoice(ctx.db, { tenantId: ctx.tenantId, customerId, department: "Events", invoiceDate, currency: ctx.currency, revenueAccountId, arAccountId, subtotal: roundMoney(amount - tax), tax, notes: `${e.code} ${e.title}`, createdBy: who(ctx).id, skipJournal: true });
  if (!r.ok) throw new EventError(r.error, 409);
  return r.id;
}
async function mustHaveCustomer(ctx: EventCtx, id: string | null): Promise<string> {
  if (!id) throw new EventError("Choose the customer the invoice goes to.", 400, { code: "customer_needed" });
  const { data } = await hotelDb(ctx.db).from("ar_customers").select("id").eq("tenant_id", ctx.tenantId).eq("id", id).maybeSingle();
  if (!data) throw new EventError("That customer was not found.");
  return id;
}

export function cancelPreview(ctx: Pick<EventCtx, "timeZone">, e: EventRecord) {
  const today = todayFor(ctx);
  const m = eventMoney(e, today);
  return cancelSettlement({ steps: e.terms.cancellationSteps, total: m.totals.total, paid: m.paid, eventDate: eventDate(ctx, e), today });
}

/** `fee` lower than the terms say needs approval. What is not paid is invoiced, or let go with approval. */
export async function cancelEvent(ctx: EventCtx, eventId: string, p: { reason: string; fee: number | null; unpaid: "invoice" | "waive"; customerId: string | null; rooms: "keep" | "release" | null }, pin?: string): Promise<{ refund: number }> {
  const e = await getEvent(ctx, eventId);
  if (e.stage !== "confirmed") throw new EventError(e.stage === "in_progress" || e.stage === "finished" ? "An event that has started is finished and closed, not cancelled." : "Only a confirmed event is cancelled.", 409);
  if (!p.reason.trim()) throw new EventError("Say why it is cancelled.");
  if (e.roomGroupId && !p.rooms) throw new EventError("Say what should happen to the rooms linked to this event.", 400, { code: "rooms_needed" });
  await noPending(ctx, e, "cancelling");
  const due = cancelPreview(ctx, e);
  const fee = p.fee == null ? due.fee : roundMoney(p.fee);
  if (fee < 0 || fee > due.fee + 0.001) throw new EventError(`The fee can't be more than ${nairaEvent(due.fee)}.`);
  const parts = settleFee(fee, due.kept + due.refund);
  const waived = p.unpaid === "waive" ? parts.owed : 0;
  const invoiced = roundMoney(parts.owed - waived);
  const by = fee < due.fee || waived > 0 ? await ctx.approve("discount_over_limit", pin) : null;
  const customerId = invoiced > 0 ? await mustHaveCustomer(ctx, p.customerId ?? e.customerId) : null;

  const m = eventMoney(e, todayFor(ctx));
  const charged = roundMoney(parts.kept + invoiced);
  const tax = taxPart(charged, m.totals);
  const taxKept = m.paid > 0 ? roundMoney((m.taxPosted * parts.kept) / m.paid) : 0;
  const income = splitRevenue(roundMoney(charged - tax), m.totals);
  const claim = { stage: "cancelled", cancelled_at: new Date().toISOString(), cancelled_by: who(ctx).id, cancel_reason: p.reason.trim(), cancel_fee: charged, rooms_decision: p.rooms, follow_up_on: null, close_totals: { ...m.totals, guests: m.guests, paid: m.paid, owed: invoiced, kept: parts.kept, taxKept } };
  await patchEvent(ctx, eventId, claim, ["confirmed"]);
  let journal: string | null = null;
  try {
    journal = await post(ctx, who(ctx).id, `Cancellation fee for ${e.code} ${e.customerName}`, e.code, { deposits: parts.kept - taxKept, receivable: invoiced, hall: -income.hall, food: -income.food, taxes: -(tax - taxKept) });
    const invoice = customerId ? await invoiceFor(ctx, e, customerId, invoiced, taxPart(invoiced, m.totals)) : null;
    check((await hotelDb(ctx.db).from("events").update({ close_journal_id: journal, invoice_id: invoice, ...(customerId ? { customer_id: customerId } : {}) }).eq("id", eventId)).error);
  } catch (err) {
    if (journal) await reverseJournalEntry(ctx.db, { tenantId: ctx.tenantId, journalEntryId: journal, actorUserId: who(ctx).id });
    await patchEvent(ctx, eventId, { stage: "confirmed", cancelled_at: null, cancelled_by: null, cancel_reason: null, cancel_fee: null, rooms_decision: e.roomsDecision, close_totals: null, close_journal_id: null, invoice_id: null }, ["cancelled"]);
    throw err;
  }
  await releaseHall(ctx, eventId);
  await settleConfirmations(ctx, e.payments.map((x) => x.id));
  await logEvent(ctx, { ...e, stage: "cancelled" }, { action: "cancelled", detail: "The event is cancelled. Stop preparing for it.", departments: ["events", "kitchen", "fb", "store", "housekeeping", "maintenance", "frontdesk", "accounts"], approvedName: by?.name, after: { reason: p.reason, fee: charged, refund: parts.refund, waived } });
  await tellWaiting(ctx);
  return { refund: parts.refund };
}

/** What still stops the event from being closed, in the order to do it. */
export function closeProblems(e: EventRecord, today: string): string[] {
  const m = eventMoney(e, today);
  const out: string[] = [];
  if (e.stage !== "finished") out.push(e.stage === "closed" ? "This event is already closed." : "Finish the event first.");
  if (!e.inspection) out.push("Check the hall and record what you found.");
  if (m.cautionHeld > 0) out.push(`Return or keep the caution fee: ${nairaEvent(m.cautionHeld)} is still held.`);
  if (m.credit > 0) out.push(`Give back ${nairaEvent(m.credit)}: the customer paid more than the bill.`);
  return out;
}

export async function closeEvent(ctx: EventCtx, eventId: string, p: { customerId: string | null }, pin?: string): Promise<{ invoiceId: string | null }> {
  const e = await getEvent(ctx, eventId);
  const [problem] = closeProblems(e, todayFor(ctx));
  if (problem) throw new EventError(problem, 409);
  await noPending(ctx, e, "closing");
  const m = eventMoney(e, todayFor(ctx));
  const customerId = m.owed > 0 ? await mustHaveCustomer(ctx, p.customerId ?? e.customerId) : null;
  const by = m.owed > 0 ? await ctx.approve("discount_over_limit", pin) : null;
  await patchEvent(ctx, eventId, { stage: "closed", closed_at: new Date().toISOString(), closed_by: who(ctx).id, close_totals: { ...m.totals, guests: m.guests, paid: m.paid, owed: m.owed } }, ["finished"]);
  let journal: string | null = null;
  let invoiceId: string | null = null;
  try {
    // Someone may have added a line or a payment between reading the bill and closing it.
    const now = eventMoney({ ...(await getEvent(ctx, eventId)), stage: "finished" }, todayFor(ctx));
    if (now.total !== m.total || now.paid !== m.paid || now.cautionHeld !== m.cautionHeld) throw new EventError("The bill changed while you were closing it. Check it and close again.", 409);
    journal = await post(ctx, who(ctx).id, `${e.code} ${e.title} closed`, e.code, { deposits: m.paid - m.taxPosted, receivable: m.owed, hall: -m.totals.revenueHall, food: -m.totals.revenueFood, taxes: -(m.totals.tax - m.taxPosted) });
    invoiceId = customerId ? await invoiceFor(ctx, e, customerId, m.owed, taxPart(m.owed, m.totals)) : null;
    check((await hotelDb(ctx.db).from("events").update({ close_journal_id: journal, invoice_id: invoiceId, ...(customerId ? { customer_id: customerId } : {}) }).eq("id", eventId)).error);
  } catch (err) {
    if (journal) await reverseJournalEntry(ctx.db, { tenantId: ctx.tenantId, journalEntryId: journal, actorUserId: who(ctx).id });
    await patchEvent(ctx, eventId, { stage: "finished", closed_at: null, closed_by: null, close_totals: null, close_journal_id: null, invoice_id: null }, ["closed"]);
    throw err;
  }
  await settleConfirmations(ctx, e.payments.map((x) => x.id));
  await logEvent(ctx, { ...e, stage: "closed" }, { action: "closed", detail: m.owed > 0 ? `Closed with ${nairaEvent(m.owed)} on an invoice.` : "Closed. The bill is fully paid.", approvedName: by?.name });
  return { invoiceId };
}

/** Correcting a closed event: the closing entry is reversed and the event goes back to finished. */
export async function reopenClosed(ctx: EventCtx, eventId: string, reason: string, pin?: string): Promise<void> {
  const e: EventDetail = await getEvent(ctx, eventId);
  if (e.stage !== "closed") throw new EventError("Only a closed event can be opened again.", 409);
  if (!reason.trim()) throw new EventError("Say why it is opened again.");
  const h = hotelDb(ctx.db);
  if (e.invoiceId) {
    const { count } = await h.from("customer_invoice_payment_lines").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenantId).eq("customer_invoice_id", e.invoiceId);
    if (count) throw new EventError("The customer has already paid part of the invoice. Ask Accounts to correct it there.", 409);
  }
  const by = await ctx.approve("void", pin);
  await patchEvent(ctx, eventId, { stage: "finished", closed_at: null, closed_by: null, close_totals: null, close_journal_id: null, invoice_id: null }, ["closed"]);
  if (e.closeJournalId) {
    const r = await reverseJournalEntry(ctx.db, { tenantId: ctx.tenantId, journalEntryId: e.closeJournalId, actorUserId: who(ctx).id, memo: `${e.code} opened again: ${reason.trim()}` });
    if (!r.ok) {
      await patchEvent(ctx, eventId, { stage: "closed", closed_at: e.closedAt, close_totals: e.closeTotals, close_journal_id: e.closeJournalId, invoice_id: e.invoiceId }, ["finished"]);
      throw new EventError(`The closing entry couldn't be reversed: ${r.error}`, 409);
    }
  }
  if (e.invoiceId) check((await h.from("customer_invoices").update({ status: "cancelled" }).eq("tenant_id", ctx.tenantId).eq("id", e.invoiceId)).error);
  await logEvent(ctx, e, { action: "reopened", detail: `Opened again: ${reason.trim()}`, approvedName: by.name });
}
