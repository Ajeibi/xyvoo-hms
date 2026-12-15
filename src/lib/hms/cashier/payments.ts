import { postFolioPayment, type PaymentMethod } from "@/lib/hms/folio-payments";
import { resolvePosTerminalForPayment } from "@/lib/hms/pos-terminals";
import { loadCashierFolio } from "@/lib/hms/cashier/folios";
import { issueReceipt, mapReceipt, type ReceiptRow } from "@/lib/hms/cashier/receipts";
import { getOpenShift } from "@/lib/hms/cashier/shifts";
import { CASHIER_METHODS, CASHIER_METHOD_LABEL, type CashierMethod, type CashierSettings } from "@/lib/hms/cashier/settings";
import type { CashierAuth } from "@/lib/hms/cashier/auth";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { linkPaymentConfirmation, loadPaymentConfirmationRules } from "@/lib/hms/payment-confirmation";
import { modeFor } from "@/lib/hms/payment-confirmation-shared";

/*
 * Settling a bill: one or more payment legs (cash, card machine, bank transfer) against one folio. Each leg is
 * recorded through the shared postFolioPayment (the same function the front desk uses), stamped with the
 * cashier and the open shift, and given a receipt. Cash is entered as the amount handed over; the part the bill
 * doesn't need is change, recorded on the receipt, so the drawer count stays right.
 *
 * Accounting confirmation (CP-12): a leg the hotel wants confirmed at the guest bill goes to accounting as
 * "confirm later". The cashier is not held at the till: the money is already counted into their cash-up, which is
 * what accounting reconciles it against (CP-13).
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

export type LegInput = {
  method: CashierMethod;
  /** Card machine and bank transfer: the amount to apply. Cash: the amount handed over (change is worked out). */
  amount: number;
  /** Card slip number or transfer reference. */
  reference?: string;
  posTerminalId?: string | null;
};

export type PlannedLeg = { method: CashierMethod; applied: number; tendered: number | null; change: number; reference: string | null; posTerminalId: string | null };

/**
 * Works out what each leg applies to the bill. Card and transfer legs apply exactly what was entered and may not
 * pass the balance. Cash goes last and covers what is left; anything handed over beyond that is change.
 * Pure, so the rounding and the change can be tested.
 */
export function planLegs(legs: LegInput[], balance: number): { ok: true; legs: PlannedLeg[]; applied: number; remaining: number } | { ok: false; error: string } {
  const due = round2(balance);
  if (!(due > 0)) return { ok: false, error: "Nothing is owed on this bill." };
  if (legs.length === 0) return { ok: false, error: "Add at least one payment." };
  if (legs.length > 4) return { ok: false, error: "Split a bill over at most four payments." };
  const planned: PlannedLeg[] = [];
  let remaining = due;
  for (const leg of legs.filter((l) => l.method !== "cash")) {
    const amount = round2(leg.amount);
    if (!(amount > 0)) return { ok: false, error: `Enter an amount for the ${CASHIER_METHOD_LABEL[leg.method].toLowerCase()} payment.` };
    if (!leg.reference?.trim()) return { ok: false, error: leg.method === "pos" ? "Enter the card machine's slip number." : "Enter the bank transfer's reference." };
    if (amount > remaining + 0.005) return { ok: false, error: `${CASHIER_METHOD_LABEL[leg.method]} can't be more than what is owed (${remaining.toLocaleString("en-NG", { minimumFractionDigits: 2 })}). Only cash can be overpaid, and the extra goes back as change.` };
    planned.push({ method: leg.method, applied: amount, tendered: null, change: 0, reference: leg.reference.trim(), posTerminalId: leg.posTerminalId ?? null });
    remaining = round2(remaining - amount);
  }
  const cash = legs.filter((l) => l.method === "cash");
  if (cash.length > 1) return { ok: false, error: "Put all the cash in one payment." };
  if (cash.length === 1) {
    const tendered = round2(cash[0].amount);
    if (!(tendered > 0)) return { ok: false, error: "Enter the cash received." };
    const applied = round2(Math.min(tendered, remaining));
    if (!(applied > 0)) return { ok: false, error: "The bill is already covered by the other payments." };
    planned.push({ method: "cash", applied, tendered, change: round2(tendered - applied), reference: cash[0].reference?.trim() || null, posTerminalId: null });
    remaining = round2(remaining - applied);
  }
  const applied = round2(planned.reduce((s, l) => s + l.applied, 0));
  return { ok: true, legs: planned, applied, remaining };
}

export type SettleResult =
  | { ok: true; receipts: ReceiptRow[]; balanceAfter: number; changeGiven: number; duplicate: boolean }
  | { ok: false; error: string; status: number; code?: string; partial?: ReceiptRow[] };

/** The receipts of a submission that was already recorded. */
async function replay(auth: CashierAuth, clientRef: string, balance: number): Promise<SettleResult> {
  const receipts: ReceiptRow[] = [];
  let change = 0;
  for (let i = 0; i < 4; i += 1) {
    const { data: line } = await auth.service.schema("hotel").from("folio_transactions").select("id").eq("tenant_id", auth.tenant.id).eq("metadata->>client_ref", `${clientRef}:${i}`).maybeSingle();
    if (!line) break;
    const { data: r } = await auth.service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", auth.tenant.id).eq("folio_transaction_id", line.id).maybeSingle();
    if (r) {
      const receipt = mapReceipt(r as Record<string, unknown>);
      receipts.push(receipt);
      change += receipt.changeGiven;
    }
  }
  return { ok: true, receipts, balanceAfter: balance, changeGiven: round2(change), duplicate: true };
}

export async function settleFolio(
  auth: CashierAuth,
  settings: CashierSettings,
  ctx: { currency: string; hotelName: string },
  input: { reservationId: string; legs: LegInput[]; note?: string; clientRef: string },
): Promise<SettleResult> {
  const shift = await getOpenShift(auth.service, auth.tenant.id, auth.user.id);
  if (!shift) return { ok: false, status: 409, code: "no_open_shift", error: "Open your shift before you record a payment." };

  for (const l of input.legs) {
    if (!CASHIER_METHODS.includes(l.method)) return { ok: false, status: 400, error: "That isn't a payment method the cashier can record." };
    if (!settings.paymentMethods[l.method]) return { ok: false, status: 400, error: `${CASHIER_METHOD_LABEL[l.method]} is switched off for this hotel.` };
  }

  const folio = await loadCashierFolio(auth.service, auth.tenant.id, input.reservationId);
  if (!folio) return { ok: false, status: 404, error: "That bill wasn't found." };

  // A retry of the same submission (a double click, a dropped connection) finds its payments already recorded and
  // hands back their receipts instead of taking the money twice.
  const prior = await auth.service.schema("hotel").from("folio_transactions").select("id").eq("tenant_id", auth.tenant.id).eq("metadata->>client_ref", `${input.clientRef}:0`).maybeSingle();
  if (prior.data) return replay(auth, input.clientRef, folio.balance);

  if (folio.blocked) return { ok: false, status: 409, error: folio.blocked };
  const plan = planLegs(input.legs, folio.balance);
  if (!plan.ok) return { ok: false, status: 400, error: plan.error };
  // A card machine must be named when the hotel has set machines up: check before anything is recorded.
  for (const l of plan.legs) {
    if (l.method !== "pos") continue;
    const t = await resolvePosTerminalForPayment(auth.service, auth.tenant.id, "pos", l.posTerminalId);
    if (!t.ok) return { ok: false, status: 400, error: t.error };
  }

  const confirmRules = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
  const receipts: ReceiptRow[] = [];
  let duplicate = false;
  let changeGiven = 0;
  let index = 0;
  for (const leg of plan.legs) {
    const done = await postFolioPayment(
      auth,
      {
        reservationId: input.reservationId,
        amount: leg.applied,
        method: leg.method as PaymentMethod,
        posTerminalId: leg.posTerminalId,
        reference: leg.reference ?? undefined,
        clientRef: `${input.clientRef}:${index}`,
        requireOpenShift: true,
        enforceOpenPeriod: true,
        metadata: { cashier: true, tendered: leg.tendered, change_given: leg.change, note: input.note?.trim() || null },
      },
      folio.folioNumber,
    );
    index += 1;
    if (!done.ok) {
      return { ok: false, status: done.status, code: done.code, error: receipts.length ? `${done.error} The earlier payment${receipts.length > 1 ? "s were" : " was"} recorded (${receipts.map((r) => r.receiptNo).join(", ")}).` : done.error, partial: receipts };
    }
    if (done.duplicate) duplicate = true;
    else if (confirmRules.ready && modeFor(confirmRules, leg.method, "guest_bill") !== "none") {
      await linkPaymentConfirmation(auth.service, {
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        link: { mode: "later", rowId: null, offline: false },
        source: "folio_payment",
        sourceId: done.line.id,
        method: leg.method,
        amount: leg.applied,
        reference: leg.reference,
        ctx: { place: "guest_bill", reservationId: input.reservationId, guestName: folio.guestName, roomCode: folio.room, confirmationCode: null },
      });
    }
    const issued = await issueReceipt(auth, {
      reservationId: input.reservationId,
      folioTransactionId: done.line.id,
      shiftId: done.shiftId ?? shift.id,
      folioNumber: folio.folioNumber,
      guestName: folio.guestName,
      roomCode: folio.room,
      summary: `Payment towards the bill${folio.folioNumber ? `, folio ${folio.folioNumber}` : ""}${folio.room ? `, room ${folio.room}` : ""}. Bill ${formatPricingAmount(round2(folio.totals.charges + folio.totals.taxes), ctx.currency)} (charges and taxes).`,
      amount: leg.applied,
      tendered: leg.tendered,
      changeGiven: leg.change,
      method: leg.method,
      reference: leg.reference,
      note: input.note?.trim() || null,
      currency: ctx.currency,
      hotelName: ctx.hotelName,
      footer: settings.receiptFooter,
      prefix: settings.receiptPrefix,
    });
    if (!issued.ok) return { ok: false, status: 500, error: `The payment was recorded but its receipt could not be issued: ${issued.error}`, partial: receipts };
    receipts.push(issued.receipt);
    changeGiven += leg.change;
  }
  const after = await loadCashierFolio(auth.service, auth.tenant.id, input.reservationId);
  return { ok: true, receipts, balanceAfter: after?.balance ?? 0, changeGiven: round2(changeGiven), duplicate };
}
