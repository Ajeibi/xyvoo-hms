import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { FOLIO_WINDOWS, getActiveCashFloatSession, insertFolioLine, mapFolioLineRow, openCashFloatSession, type FolioLineRow } from "@/lib/hms/folio";
import { notifyPaymentReceived } from "@/lib/hms/notification-rules";
import { resolvePosTerminalForPayment } from "@/lib/hms/pos-terminals";
import { listPeriods, isDateInClosedPeriod } from "@/lib/hms/accounting-periods";
import { postingDate } from "@/lib/hms/business-date";
import type { FolioAuth } from "@/app/api/hotel/folio/_lib";

/*
 * Recording a payment on a guest's bill. The one place it is done: the front desk's payments route and the
 * Cashier's routes both call this, so there is a single source of truth for what a payment does (the
 * line on the bill, the cash float it counts in, the audit line and the alert).
 * The HMS only records money: cash in the drawer, the card machine's slip, a bank transfer's reference.
 */

export const PAYMENT_METHODS = ["cash", "pos", "transfer", "direct_bill"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PostPaymentInput = {
  reservationId: string;
  amount: number;
  method: PaymentMethod;
  posTerminalId?: string | null;
  reference?: string;
  splitLeg?: (typeof FOLIO_WINDOWS)[number];
  /** Makes the payment idempotent: the same reference posts once, however often it is sent. */
  clientRef?: string;
  /** The Cashier needs an open shift; the front desk's older flow opens a float on the spot. */
  requireOpenShift?: boolean;
  /** Extra facts kept on the line (tendered cash, change given, shift id, note). */
  metadata?: Record<string, unknown>;
  /** Refuse a payment dated in a closed accounting month. */
  enforceOpenPeriod?: boolean;
  /** Money taken offline: the shift that was open when it was taken (it may be closed now). */
  shiftId?: string | null;
};

export type PostPaymentResult =
  | { ok: true; line: FolioLineRow; shiftId: string | null; cashFloatAutoOpened: boolean; duplicate: boolean }
  | { ok: false; error: string; status: number; code?: "no_open_shift" | "closed_period" };

async function findByClientRef(auth: FolioAuth, clientRef: string): Promise<FolioLineRow | null> {
  const { data } = await auth.service
    .schema("hotel")
    .from("folio_transactions")
    .select("*")
    .eq("tenant_id", auth.tenant.id)
    .eq("metadata->>client_ref", clientRef)
    .maybeSingle();
  if (!data) return null;
  return mapFolioLineRow(data as Record<string, unknown>);
}

export async function postFolioPayment(auth: FolioAuth, input: PostPaymentInput, folioNumber: string | null): Promise<PostPaymentResult> {
  if (input.clientRef) {
    const prior = await findByClientRef(auth, input.clientRef);
    if (prior) {
      return { ok: true, line: prior, shiftId: prior.cash_float_session_id ?? ((prior.metadata.shift_id as string | undefined) ?? null), cashFloatAutoOpened: false, duplicate: true };
    }
  }

  if (input.enforceOpenPeriod) {
    try {
      const [periods, date] = await Promise.all([listPeriods(auth.service, auth.tenant.id), postingDate(auth.service, auth.tenant.id)]);
      if (isDateInClosedPeriod(periods, date)) {
        return { ok: false, status: 409, code: "closed_period", error: `The accounting month ${date.slice(0, 7)} is closed, so a payment can't be recorded in it. Ask Accounts to reopen it.` };
      }
    } catch {
      // If periods can't be read the posting layer still refuses a closed month.
    }
  }

  const terminal = await resolvePosTerminalForPayment(auth.service, auth.tenant.id, input.method, input.posTerminalId);
  if (!terminal.ok) return { ok: false, error: terminal.error, status: 400 };

  // The shift this money belongs to. Cash is counted in the float; other methods only carry the shift id.
  let session: Record<string, unknown> | null = input.shiftId ? { id: input.shiftId } : await getActiveCashFloatSession(auth.service, auth.tenant.id);
  let cashFloatAutoOpened = false;
  if (!session && input.requireOpenShift) {
    return { ok: false, status: 409, code: "no_open_shift", error: "Open your shift before you record a payment." };
  }
  if (!session && input.method === "cash") {
    const opened = await openCashFloatSession(auth.service, { tenantId: auth.tenant.id, openedBy: auth.user.id, openingBalance: 0 });
    if (!opened.session) return { ok: false, error: opened.error ?? "Could not open cash float session.", status: 500 };
    session = opened.session;
    cashFloatAutoOpened = true;
    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "cash_float_opened",
      entityType: "cash_float_session",
      entityId: session.id as string,
      after: { openingBalance: 0, autoOpened: true },
    });
  }
  const shiftId = (session?.id as string | undefined) ?? null;

  const label = input.method === "pos" ? "pos" : input.method === "transfer" ? "bank transfer" : input.method;
  const { line, error } = await insertFolioLine(auth.service, {
    tenantId: auth.tenant.id,
    reservationId: input.reservationId,
    kind: "payment",
    amount: input.amount,
    method: input.method,
    description: terminal.terminal ? `Payment (pos · ${terminal.terminal.name})` : `Payment (${label})`,
    posTerminal: terminal.terminal,
    postedBy: auth.user.id,
    reference: input.reference,
    splitLeg: input.splitLeg ?? "guest",
    cashFloatSessionId: input.method === "cash" ? (shiftId ?? undefined) : undefined,
    metadata: { ...(input.metadata ?? {}), ...(input.clientRef ? { client_ref: input.clientRef } : {}), ...(shiftId ? { shift_id: shiftId } : {}) },
  });
  if (error || !line) {
    // Two requests with one reference racing: the database's unique index lets one through, the other gets that line back.
    if (input.clientRef && /duplicate|unique|23505/i.test(error ?? "")) {
      const prior = await findByClientRef(auth, input.clientRef);
      if (prior) return { ok: true, line: prior, shiftId, cashFloatAutoOpened: false, duplicate: true };
    }
    return { ok: false, error: error ?? "Could not post payment.", status: 500 };
  }

  await writeAuditLog({
    tenantId: auth.tenant.id,
    actorUserId: auth.user.id,
    action: "folio_payment_posted",
    entityType: "folio_transaction",
    entityId: line.id,
    after: { amount: input.amount, method: input.method, posTerminal: terminal.terminal?.name ?? null, shiftId, reference: input.reference ?? null },
  });
  await notifyPaymentReceived({
    tenantId: auth.tenant.id,
    amount: input.amount,
    method: input.method,
    folioNumber: folioNumber ?? "",
    entityId: line.id,
  });
  return { ok: true, line, shiftId, cashFloatAutoOpened, duplicate: false };
}
