import type { SupabaseClient } from "@supabase/supabase-js";
import { verifyPersonalApproval, logFailedApproval } from "@/lib/hms/approvals";
import { lookupActorSnapshot } from "@/lib/hms/audit";
import { sendAlert } from "@/lib/hms/alerts";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { rejectEventPayment } from "@/lib/hms/events/money";
import {
  CONFIRM_METHOD_LABEL,
  NO_CONFIRMATION_RULES,
  agoText,
  canApproveFallback,
  fallbackWho,
  fallbackWindow,
  inboxFilterFor,
  isConfirmMethod,
  modeFor,
  nextState,
  normalizePaymentConfirmationRules,
  ruleRowsFor,
  type ConfirmMethod,
  type ConfirmPlace,
  type ConfirmState,
  type ConfirmationStatus,
  type FallbackMode,
  type FallbackUsed,
  type InboxFilter,
  type PaymentConfirmationRules,
} from "@/lib/hms/payment-confirmation-shared";

/*
 * Payment confirmation (CP-7 to CP-10), server side only: this file reaches approvals.ts, so it must never be
 * imported by browser code.
 *
 * Flow at check-in, for a payment whose mode is "before":
 *   1. gatePayment, before anything is saved: asks accounting (an "awaiting" row and an alert) and refuses the
 *      check-in with code awaiting_confirmation. The desk polls the row and sends the check-in again with its id.
 *   2. Confirmed, or let through on the admin's fallback: gatePayment lets the check-in go ahead.
 *   3. linkPaymentConfirmation, once the money is recorded: ties the row to the deposit the money became.
 * A "later" payment goes straight ahead and gets its row in step 3. An offline check-in always goes ahead; its
 * "before" payment comes in as gone-ahead-unconfirmed for accounting to decide.
 * Rejecting a payment that is on the bill adds a reversing line (never a delete) and flags the stay.
 * The HMS records payments only; it never takes them.
 */

export type StoredConfirmationRules = PaymentConfirmationRules & { ready: boolean };

const SETTINGS_COLUMNS =
  "fallback_mode,fallback_after_minutes,accounting_hours_start,accounting_hours_end,fallback_roles,confirmer_roles,confirmer_user_ids,reject_blocks_checkout,updated_at";

/** The hotel's rules. Before the migration has run nothing is confirmed (ready: false), so nothing changes. */
export async function loadPaymentConfirmationRules(db: SupabaseClient, tenantId: string): Promise<StoredConfirmationRules> {
  const [s, r] = await Promise.all([
    db.schema("hotel").from("payment_confirmation_settings").select(SETTINGS_COLUMNS).eq("tenant_id", tenantId).maybeSingle(),
    db.schema("hotel").from("payment_confirmation_rules").select("method,place,mode").eq("tenant_id", tenantId),
  ]);
  if (s.error || r.error) return { ...NO_CONFIRMATION_RULES, ready: false };
  return { ...normalizePaymentConfirmationRules(s.data as Record<string, unknown> | null, r.data as { method: string; place: string; mode: string }[]), ready: true };
}

export async function savePaymentConfirmationRules(
  db: SupabaseClient,
  tenantId: string,
  userId: string,
  rules: PaymentConfirmationRules,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error: sErr } = await db
    .schema("hotel")
    .from("payment_confirmation_settings")
    .upsert(
      {
        tenant_id: tenantId,
        fallback_mode: rules.fallbackMode,
        fallback_after_minutes: rules.fallbackAfterMinutes,
        accounting_hours_start: rules.accountingHours?.start ?? null,
        accounting_hours_end: rules.accountingHours?.end ?? null,
        fallback_roles: rules.fallbackRoles,
        confirmer_roles: rules.confirmerRoles,
        confirmer_user_ids: rules.confirmerUserIds,
        reject_blocks_checkout: rules.rejectBlocksCheckout,
        updated_at: new Date().toISOString(),
        updated_by: userId,
      },
      { onConflict: "tenant_id" },
    );
  if (sErr) return { ok: false, error: sErr.message };
  const { error: dErr } = await db.schema("hotel").from("payment_confirmation_rules").delete().eq("tenant_id", tenantId);
  if (dErr) return { ok: false, error: dErr.message };
  const rows = ruleRowsFor(rules).map((r) => ({ tenant_id: tenantId, ...r }));
  if (rows.length) {
    const { error } = await db.schema("hotel").from("payment_confirmation_rules").insert(rows);
    if (error) return { ok: false, error: error.message };
  }
  return { ok: true };
}

const naira = (n: number) => `₦${Number(n).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const round = (n: number) => Math.round(n * 100) / 100;

const ROW_COLUMNS =
  "id,tenant_id,source,source_id,reservation_id,place,method,amount,reference,mode,state,guest_name,room_code,confirmation_code,asked_by,asked_at,decided_by,decided_at,reason,fallback_used,fallback_by,fallback_at,used_at,settled_at,settled_by,reversal_line_id";

export type ConfirmSource = "deposit" | "folio_payment" | "outlet_sale" | "event_payment";

export type ConfirmationRow = {
  id: string;
  tenant_id: string;
  source: ConfirmSource;
  source_id: string | null;
  reservation_id: string | null;
  place: string;
  method: ConfirmMethod;
  amount: number;
  reference: string | null;
  mode: "before" | "later";
  state: ConfirmState;
  guest_name: string | null;
  room_code: string | null;
  confirmation_code: string | null;
  asked_by: string | null;
  asked_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reason: string | null;
  fallback_used: FallbackUsed | null;
  fallback_by: string | null;
  fallback_at: string | null;
  used_at: string | null;
  settled_at: string | null;
  settled_by: string | null;
  reversal_line_id: string | null;
};

async function loadRow(db: SupabaseClient, tenantId: string, id: string): Promise<ConfirmationRow | null> {
  const { data } = await db.schema("hotel").from("payment_confirmations").select(ROW_COLUMNS).eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  return (data as ConfirmationRow | null) ?? null;
}

export function statusOf(row: ConfirmationRow, rules: PaymentConfirmationRules, now = new Date()): ConfirmationStatus {
  return {
    id: row.id,
    state: row.state,
    mode: row.mode,
    amount: Number(row.amount),
    method: row.method,
    askedAt: row.asked_at,
    decidedAt: row.decided_at,
    reason: row.reason,
    fallbackMode: rules.fallbackMode,
    fallback: row.state === "awaiting" ? fallbackWindow(rules, row.asked_at, now) : { open: false, opensAt: null, why: null },
    fallbackWho: fallbackWho(rules),
    usedAt: row.used_at,
  };
}

/** For the desk while it waits. */
export async function confirmationStatus(db: SupabaseClient, tenantId: string, id: string): Promise<ConfirmationStatus | null> {
  const row = await loadRow(db, tenantId, id);
  if (!row) return null;
  const rules = await loadPaymentConfirmationRules(db, tenantId);
  return statusOf(row, rules);
}

const placeWords = (place: string) => (place === "check_in" ? "check-in" : place === "checkout" ? "checkout" : place.startsWith("outlet") ? "an outlet" : place === "event" ? "Events" : "the guest bill");
const guestWords = (r: Pick<ConfirmationRow, "guest_name" | "room_code">) =>
  `${r.guest_name ?? "a guest"}${r.room_code ? `, room ${r.room_code}` : ""}`;

/* Alerts. Waiting and fallback go to the money group (Accounts, cashiers, owners and admins); confirmed goes to
 * the person who took the money; rejected goes to the front desk group and the person who took it. */

async function alertWaiting(row: ConfirmationRow) {
  await sendAlert({
    tenantId: row.tenant_id,
    type: "payment_confirmation_waiting",
    title: `Confirm ${naira(row.amount)} ${CONFIRM_METHOD_LABEL[row.method].toLowerCase()}`,
    body: `The desk is waiting at ${placeWords(row.place)} for ${guestWords(row)}. Check the money came in, then confirm or reject it.`,
    severity: "warning",
    entityType: "payment_confirmation",
    entityId: row.id,
    metadata: { amount: row.amount, method: row.method, place: row.place, reservationId: row.reservation_id },
    dedupeHours: 1,
  });
}

async function alertFallback(row: ConfirmationRow, how: FallbackUsed, byName: string | null) {
  const what =
    how === "manager"
      ? `${byName ?? "A manager"} approved it with their PIN`
      : how === "offline"
        ? "it was taken on a device with no connection"
        : "the desk went ahead with it marked pending";
  await sendAlert({
    tenantId: row.tenant_id,
    type: "payment_fallback_used",
    title: `Unconfirmed ${naira(row.amount)} ${CONFIRM_METHOD_LABEL[row.method].toLowerCase()} went ahead`,
    body: `Nobody in accounting confirmed it in time at ${placeWords(row.place)} for ${guestWords(row)}, so ${what}. Confirm or reject it.`,
    severity: "warning",
    entityType: "payment_confirmation",
    entityId: row.id,
    metadata: { amount: row.amount, method: row.method, fallback: how, reservationId: row.reservation_id },
  });
}

async function alertDecided(row: ConfirmationRow, state: "confirmed" | "rejected", reason: string | null, reversed: boolean) {
  if (state === "confirmed") {
    if (!row.asked_by) return;
    await sendAlert({
      tenantId: row.tenant_id,
      type: "payment_confirmed",
      title: `${naira(row.amount)} ${CONFIRM_METHOD_LABEL[row.method].toLowerCase()} confirmed`,
      body: `Accounting confirmed the payment for ${guestWords(row)}.`,
      severity: "info",
      entityType: "payment_confirmation",
      entityId: row.id,
      toUserId: row.asked_by,
      onlyToUser: true,
      metadata: { amount: row.amount, method: row.method, reservationId: row.reservation_id },
    });
    return;
  }
  await sendAlert({
    tenantId: row.tenant_id,
    type: "payment_rejected",
    title: `${naira(row.amount)} ${CONFIRM_METHOD_LABEL[row.method].toLowerCase()} rejected`,
    body:
      row.source === "outlet_sale"
        ? `Accounting rejected a sale payment at an outlet${reason ? `: ${reason}` : ""}. The sale stays on record; collect the money again or void the sale.`
        : `Accounting rejected the payment for ${guestWords(row)}${reason ? `: ${reason}` : ""}.${reversed ? ` It was taken off the bill, so ${row.source === "event_payment" ? "the customer" : "the guest"} owes it again.` : ""}`,
    severity: "critical",
    entityType: row.reservation_id ? "reservation" : "payment_confirmation",
    entityId: row.reservation_id ?? row.id,
    toUserId: row.asked_by,
    metadata: { amount: row.amount, method: row.method, confirmationId: row.id, reservationId: row.reservation_id },
  });
}

export type ConfirmContext = {
  place: ConfirmPlace;
  reservationId?: string | null;
  guestName?: string | null;
  roomCode?: string | null;
  confirmationCode?: string | null;
  /** From the desk: the confirmation it waited on. */
  paymentConfirmationId?: string;
  confirmationFallback?: FallbackMode;
  fallbackPin?: string;
};

/** Who the payment is for, so accounting sees a name and a room (CP-12: guest bill and checkout payments). */
export async function stayContext(
  db: SupabaseClient,
  tenantId: string,
  reservationId: string,
): Promise<Pick<ConfirmContext, "reservationId" | "guestName" | "roomCode" | "confirmationCode">> {
  const { data } = await db
    .schema("hotel")
    .from("reservations")
    .select("id,confirmation_code,room_unit_id,reservation_guests(is_primary,guests(first_name,last_name))")
    .eq("tenant_id", tenantId)
    .eq("id", reservationId)
    .maybeSingle();
  if (!data) return { reservationId };
  type G = { first_name?: string | null; last_name?: string | null };
  const guests = (data.reservation_guests ?? []) as unknown as { is_primary: boolean; guests: G | G[] | null }[];
  const primary = guests.find((g) => g.is_primary) ?? guests[0];
  const g = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
  let roomCode: string | null = null;
  if (data.room_unit_id) {
    const { data: unit } = await db.schema("hotel").from("room_units").select("room_code").eq("tenant_id", tenantId).eq("id", data.room_unit_id as string).maybeSingle();
    roomCode = (unit?.room_code as string | null) ?? null;
  }
  return {
    reservationId,
    guestName: g ? `${g.first_name ?? ""} ${g.last_name ?? ""}`.trim() || null : null,
    roomCode,
    confirmationCode: (data.confirmation_code as string | null) ?? null,
  };
}

/** What gatePayment hands to linkPaymentConfirmation once the money is recorded. */
export type ConfirmLink = { mode: "before" | "later"; rowId: string | null; offline: boolean };

export type GateRefusal = { ok: false; status: number; error: string; confirmation: ConfirmationStatus };
export type GateResult = { ok: true; link: ConfirmLink | null } | GateRefusal;

/**
 * Before anything is saved. For a "before" payment: ask accounting, or go ahead once it decided or the admin's
 * fallback was used. Rejected stops here: nothing was recorded, so there is nothing to reverse.
 */
export async function gatePayment(
  service: SupabaseClient,
  args: {
    tenantId: string;
    userId: string;
    signedInRole: string | null | undefined;
    method: string;
    amount: number;
    reference: string | null;
    tookOffline: boolean;
    ctx: ConfirmContext;
    rules?: StoredConfirmationRules;
    /** What the money becomes once recorded. Check-in deposits by default. */
    source?: ConfirmSource;
  },
): Promise<GateResult> {
  const rules = args.rules ?? (await loadPaymentConfirmationRules(service, args.tenantId));
  if (!rules.ready || !isConfirmMethod(args.method) || args.amount <= 0) return { ok: true, link: null };
  const method = args.method;
  const mode = modeFor(rules, method, args.ctx.place);
  if (mode === "none") return { ok: true, link: null };
  if (mode === "later") return { ok: true, link: { mode: "later", rowId: null, offline: false } };
  const amount = round(args.amount);
  // This desk's undecided, unused requests for the same stay, place, method and amount: a send that timed
  // out and came again. They hold no money.
  const openAsks = () =>
    service
      .schema("hotel")
      .from("payment_confirmations")
      .select(ROW_COLUMNS)
      .eq("tenant_id", args.tenantId)
      .eq("reservation_id", args.ctx.reservationId as string)
      .eq("place", args.ctx.place)
      .eq("method", method)
      .eq("amount", amount)
      .eq("asked_by", args.userId)
      .eq("mode", "before")
      .eq("state", "awaiting")
      .is("used_at", null)
      .order("asked_at", { ascending: false });

  // Offline: the guest is already in. It comes through as gone-ahead-unconfirmed for accounting, and any
  // request the desk left waiting for the same payment is dropped so accounting doesn't see it twice.
  if (args.tookOffline) {
    if (args.ctx.reservationId) {
      const { data: stale } = await openAsks();
      const ids = ((stale ?? []) as ConfirmationRow[]).map((r) => r.id);
      if (ids.length) await service.schema("hotel").from("payment_confirmations").delete().in("id", ids).eq("state", "awaiting").is("used_at", null);
    }
    return { ok: true, link: { mode: "before", rowId: null, offline: true } };
  }

  const refuse = (row: ConfirmationRow, error: string, status = 409): GateRefusal => ({ ok: false, status, error, confirmation: statusOf(row, rules) });

  let row = args.ctx.paymentConfirmationId ? await loadRow(service, args.tenantId, args.ctx.paymentConfirmationId) : null;
  if (!row && !args.ctx.paymentConfirmationId && args.ctx.reservationId) {
    // Sent again without the id (the first answer never reached the desk): keep the one request.
    const { data: open } = await openAsks().limit(1);
    const again = ((open ?? []) as ConfirmationRow[])[0];
    if (again) return refuse(again, `${naira(amount)} by ${CONFIRM_METHOD_LABEL[method].toLowerCase()} needs accounting to confirm it first. Waiting for accounting…`);
  }
  if (row && (row.used_at || row.mode !== "before" || row.method !== method || Math.abs(Number(row.amount) - amount) > 0.009)) {
    // The desk changed the amount or method, or this one was used already: ask again. A request nobody decided
    // holds no money, so it is dropped rather than left in accounting's list.
    if (row.state === "awaiting" && !row.used_at) await service.schema("hotel").from("payment_confirmations").delete().eq("id", row.id).eq("state", "awaiting");
    row = null;
  }

  if (!row) {
    const { data, error } = await service
      .schema("hotel")
      .from("payment_confirmations")
      .insert({
        tenant_id: args.tenantId,
        source: args.source ?? "deposit",
        reservation_id: args.ctx.reservationId ?? null,
        place: args.ctx.place,
        method,
        amount,
        reference: args.reference,
        mode: "before",
        state: "awaiting",
        guest_name: args.ctx.guestName ?? null,
        room_code: args.ctx.roomCode ?? null,
        confirmation_code: args.ctx.confirmationCode ?? null,
        asked_by: args.userId,
      })
      .select(ROW_COLUMNS)
      .single();
    if (error || !data) {
      // The table is missing or the insert failed: don't hold the guest at the desk over it.
      console.error("[payment-confirmation] could not ask accounting", error);
      return { ok: true, link: null };
    }
    row = data as ConfirmationRow;
    await alertWaiting(row);
    await writeAuditLog({
      tenantId: args.tenantId,
      actorUserId: args.userId,
      action: "payment_confirmation_asked",
      entityType: "payment_confirmation",
      entityId: row.id,
      after: { amount, method, place: args.ctx.place, reservation_id: args.ctx.reservationId ?? null },
    });
    return refuse(row, `${naira(amount)} by ${CONFIRM_METHOD_LABEL[method].toLowerCase()} needs accounting to confirm it first. Waiting for accounting…`);
  }

  if (row.state === "confirmed" || row.state === "pending_fallback") return { ok: true, link: { mode: "before", rowId: row.id, offline: false } };
  if (row.state === "rejected") {
    return refuse(row, `Accounting rejected this payment${row.reason ? `: ${row.reason}` : ""}. Take the payment again another way, or check with accounting.`);
  }
  if (row.state !== "awaiting") return { ok: true, link: null };

  if (!args.ctx.confirmationFallback) return refuse(row, "Waiting for accounting to confirm this payment…");

  // The admin's fallback, once accounting had its time (or is closed).
  const window = fallbackWindow(rules, row.asked_at, new Date());
  if (!window.open) return refuse(row, "Accounting still has time to answer. The other option opens when the wait is over.");
  if (args.ctx.confirmationFallback !== rules.fallbackMode) return refuse(row, "The hotel's settings changed; look at the options again.");

  let byId = args.userId;
  let byName: string | null = null;
  if (rules.fallbackMode === "manager") {
    if (args.signedInRole === "owner" || args.signedInRole === "admin") {
      byName = "Owner or admin at the desk";
    } else {
      const pin = args.ctx.fallbackPin?.trim();
      if (!pin) return refuse(row, `Ask ${fallbackWho(rules)} to approve with their PIN.`);
      const approver = await verifyPersonalApproval(service, args.tenantId, pin, (p) => canApproveFallback(rules, p));
      if (!approver) {
        await logFailedApproval(service, args.tenantId);
        return refuse(row, `That PIN can't approve this. Ask ${fallbackWho(rules)}.`);
      }
      byId = approver.userId;
      byName = approver.name;
    }
  }

  const nowIso = new Date().toISOString();
  const { data: moved } = await service
    .schema("hotel")
    .from("payment_confirmations")
    .update({ state: "pending_fallback", fallback_used: rules.fallbackMode, fallback_by: byId, fallback_at: nowIso, updated_at: nowIso })
    .eq("id", row.id)
    .eq("state", "awaiting")
    .select(ROW_COLUMNS)
    .maybeSingle();
  if (!moved) {
    // Accounting decided in the same moment: go by what they decided.
    const fresh = await loadRow(service, args.tenantId, row.id);
    if (fresh?.state === "confirmed") return { ok: true, link: { mode: "before", rowId: fresh.id, offline: false } };
    return refuse(fresh ?? row, "Accounting just answered; look again.");
  }
  await alertFallback(moved as ConfirmationRow, rules.fallbackMode, byName);
  await writeAuditLog({
    tenantId: args.tenantId,
    actorUserId: args.userId,
    action: "payment_confirmation_fallback",
    entityType: "payment_confirmation",
    entityId: row.id,
    before: { state: "awaiting" },
    after: { state: "pending_fallback", fallback: rules.fallbackMode, approved_by: rules.fallbackMode === "manager" ? byId : null, approver_name: byName, why: window.why },
  });
  return { ok: true, link: { mode: "before", rowId: row.id, offline: false } };
}

/**
 * Once the money is recorded: ties the confirmation to what the money became (a check-in deposit, a payment line
 * on the guest bill, an outlet sale), or opens one for a "later" or offline payment.
 */
export async function linkPaymentConfirmation(
  service: SupabaseClient,
  args: {
    tenantId: string;
    userId: string;
    link: ConfirmLink;
    /** Check-in deposits by default. */
    source?: ConfirmSource;
    /** The deposit, folio line or outlet sale the money became. */
    sourceId: string | null;
    method: string;
    amount: number;
    reference: string | null;
    ctx: ConfirmContext;
  },
): Promise<void> {
  const { link } = args;
  const nowIso = new Date().toISOString();
  if (link.rowId) {
    const { error } = await service
      .schema("hotel")
      .from("payment_confirmations")
      .update({
        source: args.source ?? "deposit",
        source_id: args.sourceId,
        reservation_id: args.ctx.reservationId ?? null,
        guest_name: args.ctx.guestName ?? null,
        room_code: args.ctx.roomCode ?? null,
        confirmation_code: args.ctx.confirmationCode ?? null,
        used_at: nowIso,
        updated_at: nowIso,
      })
      .eq("tenant_id", args.tenantId)
      .eq("id", link.rowId);
    if (error) console.error("[payment-confirmation] could not tie the confirmation to the stay", error);
    return;
  }
  if (!isConfirmMethod(args.method)) return;
  const { data, error } = await service
    .schema("hotel")
    .from("payment_confirmations")
    .insert({
      tenant_id: args.tenantId,
      source: args.source ?? "deposit",
      source_id: args.sourceId,
      reservation_id: args.ctx.reservationId ?? null,
      place: args.ctx.place,
      method: args.method,
      amount: round(args.amount),
      reference: args.reference,
      mode: link.mode,
      state: link.offline ? "pending_fallback" : "awaiting",
      guest_name: args.ctx.guestName ?? null,
      room_code: args.ctx.roomCode ?? null,
      confirmation_code: args.ctx.confirmationCode ?? null,
      asked_by: args.userId,
      used_at: nowIso,
      ...(link.offline ? { fallback_used: "offline", fallback_by: args.userId, fallback_at: nowIso } : {}),
    })
    .select(ROW_COLUMNS)
    .single();
  if (error || !data) {
    console.error("[payment-confirmation] could not open a confirmation", error);
    return;
  }
  if (link.offline) await alertFallback(data as ConfirmationRow, "offline", null);
}

type DecideOutcome = { ok: true; state: ConfirmState; reversed: boolean } | { ok: false; status: number; error: string };

/** Accounting confirms or rejects. Rejecting money that is on the bill adds a reversing line; nothing is deleted. */
export async function decidePaymentConfirmation(
  service: SupabaseClient,
  args: { tenantId: string; userId: string; id: string; action: "confirm" | "reject"; reason?: string | null },
): Promise<DecideOutcome> {
  const row = await loadRow(service, args.tenantId, args.id);
  if (!row) return { ok: false, status: 404, error: "Payment not found." };
  const to = nextState(row.state, args.action);
  if (!to) return { ok: false, status: 409, error: `This payment was already ${row.state === "confirmed" ? "confirmed" : row.state === "rejected" ? "rejected" : "decided"}.` };
  const reason = args.reason?.trim() || null;
  if (to === "rejected" && !reason) return { ok: false, status: 400, error: "Say why the payment is rejected." };

  const nowIso = new Date().toISOString();
  const { data: moved } = await service
    .schema("hotel")
    .from("payment_confirmations")
    .update({
      state: to,
      decided_by: args.userId,
      decided_at: nowIso,
      reason,
      updated_at: nowIso,
      // Rejected while the desk still waited: the money never reached the bill, so there is nothing to settle.
      ...(to === "rejected" && !row.used_at ? { settled_at: nowIso, settled_by: args.userId } : {}),
    })
    .eq("id", row.id)
    .eq("state", row.state)
    .select("id")
    .maybeSingle();
  if (!moved) return { ok: false, status: 409, error: "Someone else just decided this payment. Refresh the list." };

  let reversed = false;
  if (to === "rejected") {
    try {
      reversed = await reverseOnBill(service, row, args.userId, reason);
    } catch (e) {
      // The event still counts this money, so the rejection is undone rather than leaving the two out of step.
      console.error("[payment-confirmation] event payment not taken off", e);
      const { error: undoError } = await service
        .schema("hotel")
        .from("payment_confirmations")
        .update({ state: row.state, decided_by: row.decided_by, decided_at: row.decided_at, reason: row.reason, settled_at: row.settled_at, settled_by: row.settled_by, updated_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("state", to);
      if (undoError) console.error("[payment-confirmation] rejection not undone", undoError);
      return { ok: false, status: 503, error: "The payment couldn't be taken off the event, so it was not rejected. Try again." };
    }
  }

  await writeAuditLog({
    tenantId: args.tenantId,
    actorUserId: args.userId,
    action: to === "confirmed" ? "payment_confirmed" : "payment_rejected",
    entityType: "payment_confirmation",
    entityId: row.id,
    before: { state: row.state },
    after: { state: to, reason, amount: Number(row.amount), method: row.method, reservation_id: row.reservation_id, reversed },
  });
  await alertDecided({ ...row, state: to }, to === "confirmed" ? "confirmed" : "rejected", reason, reversed);
  return { ok: true, state: to, reversed };
}

/**
 * A rejected payment that is already on the guest's bill gets a reversing line: a "refund" of the same money by
 * the same method, so the bill owes it again and the night audit nets the takings back out. Check-in deposits
 * reverse the line they were applied as; guest bill and checkout payments reverse their own line. Outlet sales
 * paid in cash, POS or transfer have no bill, so there is nothing to reverse: the alert tells the outlet.
 * Returns whether a line was added.
 */
async function reverseOnBill(service: SupabaseClient, row: ConfirmationRow, userId: string, reason: string | null): Promise<boolean> {
  if (!row.source_id || row.reversal_line_id || row.source === "outlet_sale") return false;
  // An event payment is not on a guest bill: it is marked rejected on the event and its posting is reversed.
  if (row.source === "event_payment") return rejectEventPayment(service, { tenantId: row.tenant_id, paymentId: row.source_id, userId, reason });
  let lineId: string | null = null;
  let depositId: string | null = null;
  if (row.source === "deposit") {
    const { data: dep } = await service
      .schema("hotel")
      .from("reservation_deposits")
      .select("id,applied_folio_line_id")
      .eq("tenant_id", row.tenant_id)
      .eq("id", row.source_id)
      .maybeSingle();
    lineId = (dep?.applied_folio_line_id as string | null) ?? null;
    depositId = (dep?.id as string | null) ?? null;
  } else {
    lineId = row.source_id;
  }
  if (!lineId) return false;
  const { data: applied } = await service
    .schema("hotel")
    .from("folio_transactions")
    .select("id,reservation_id,amount,method,currency_code,voided_at")
    .eq("tenant_id", row.tenant_id)
    .eq("id", lineId)
    .maybeSingle();
  if (!applied || applied.voided_at) return false;
  const method = applied.method === "card" ? "pos" : String(applied.method ?? row.method);
  const amount = round(Math.abs(Number(applied.amount)));
  const { data: line, error } = await service
    .schema("hotel")
    .from("folio_transactions")
    .insert({
      tenant_id: row.tenant_id,
      reservation_id: applied.reservation_id,
      kind: "refund",
      amount,
      method,
      status: "posted",
      description: `Payment rejected by accounting (${CONFIRM_METHOD_LABEL[row.method].toLowerCase()})${reason ? `: ${reason}` : ""}`.slice(0, 300),
      department: null,
      posted_by: userId,
      reference: `confirmation:${row.id}`,
      split_leg: "guest",
      currency_code: (applied.currency_code as string | null) ?? "NGN",
      metadata: { paymentConfirmationId: row.id, ...(depositId ? { depositId } : {}), reverses: applied.id, rejected: true },
    })
    .select("id")
    .single();
  if (error || !line) {
    console.error("[payment-confirmation] reversing line not added", error);
    return false;
  }
  await service.schema("hotel").from("payment_confirmations").update({ reversal_line_id: line.id }).eq("id", row.id);
  return true;
}

/** A rejection is settled when the guest paid it again; checkout settles them once the bill is clear. */
export async function settleRejections(
  service: SupabaseClient,
  args: { tenantId: string; userId: string; reservationId?: string; id?: string },
): Promise<number> {
  let q = service
    .schema("hotel")
    .from("payment_confirmations")
    .update({ settled_at: new Date().toISOString(), settled_by: args.userId, updated_at: new Date().toISOString() })
    .eq("tenant_id", args.tenantId)
    .eq("state", "rejected")
    .is("settled_at", null);
  if (args.reservationId) q = q.eq("reservation_id", args.reservationId);
  if (args.id) q = q.eq("id", args.id);
  const { data } = await q.select("id");
  const n = data?.length ?? 0;
  if (n) {
    await writeAuditLog({
      tenantId: args.tenantId,
      actorUserId: args.userId,
      action: "payment_rejection_settled",
      entityType: args.reservationId ? "reservation" : "payment_confirmation",
      entityId: args.reservationId ?? args.id ?? null,
      after: { settled: n },
    });
  }
  return n;
}

export type StayConfirmationWarning = {
  id: string;
  state: ConfirmState;
  amount: number;
  method: ConfirmMethod;
  reason: string | null;
  fallbackUsed: FallbackUsed | null;
  askedAt: string;
};

/** What the stay and the bill show: payments still unconfirmed, and rejections not yet settled. */
export async function stayConfirmationWarnings(db: SupabaseClient, tenantId: string, reservationId: string): Promise<StayConfirmationWarning[]> {
  const { data, error } = await db
    .schema("hotel")
    .from("payment_confirmations")
    .select("id,state,amount,method,reason,fallback_used,asked_at,settled_at,used_at,mode")
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .in("state", ["awaiting", "pending_fallback", "rejected"])
    .order("asked_at", { ascending: false });
  if (error || !data) return [];
  return data
    .filter((r) => (r.state === "rejected" ? !r.settled_at : Boolean(r.used_at)))
    .map((r) => ({
      id: r.id as string,
      state: r.state as ConfirmState,
      amount: Number(r.amount),
      method: r.method as ConfirmMethod,
      reason: (r.reason as string | null) ?? null,
      fallbackUsed: (r.fallback_used as FallbackUsed | null) ?? null,
      askedAt: r.asked_at as string,
    }));
}

/** Unsettled rejections on a stay, for checkout. Empty before the migration has run. */
export async function unsettledRejections(db: SupabaseClient, tenantId: string, reservationId: string): Promise<{ id: string; amount: number }[]> {
  const { data, error } = await db
    .schema("hotel")
    .from("payment_confirmations")
    .select("id,amount")
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .eq("state", "rejected")
    .is("settled_at", null);
  if (error || !data) return [];
  return data.map((r) => ({ id: r.id as string, amount: Number(r.amount) }));
}

export type InboxItem = {
  id: string;
  filter: InboxFilter;
  state: ConfirmState;
  mode: "before" | "later";
  amount: number;
  method: ConfirmMethod;
  place: string;
  reference: string | null;
  guestName: string | null;
  roomCode: string | null;
  confirmationCode: string | null;
  reservationId: string | null;
  askedBy: string | null;
  askedAt: string;
  ago: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  fallbackUsed: FallbackUsed | null;
  fallbackBy: string | null;
  settledAt: string | null;
  reversed: boolean;
};

const FILTER_STATES: Record<InboxFilter, ConfirmState[]> = {
  waiting: ["awaiting"],
  unconfirmed: ["awaiting", "pending_fallback"],
  rejected: ["rejected"],
  confirmed: ["confirmed"],
};

/** Accounting's inbox, newest first; names resolved for who took and who decided. */
export async function listPaymentConfirmations(
  db: SupabaseClient,
  tenantId: string,
  filter: InboxFilter,
): Promise<{ ready: boolean; items: InboxItem[]; counts: Record<InboxFilter, number> }> {
  const counts: Record<InboxFilter, number> = { waiting: 0, unconfirmed: 0, rejected: 0, confirmed: 0 };
  const { data: open, error: openErr } = await db
    .schema("hotel")
    .from("payment_confirmations")
    .select("state,mode,settled_at")
    .eq("tenant_id", tenantId)
    .in("state", ["awaiting", "pending_fallback", "rejected"]);
  if (openErr) return { ready: false, items: [], counts };
  for (const r of open ?? []) {
    if (r.state === "rejected" && r.settled_at) continue;
    const f = inboxFilterFor({ state: r.state as ConfirmState, mode: r.mode as "before" | "later" });
    if (f) counts[f] += 1;
  }

  let q = db
    .schema("hotel")
    .from("payment_confirmations")
    .select(ROW_COLUMNS)
    .eq("tenant_id", tenantId)
    .in("state", FILTER_STATES[filter])
    .order("asked_at", { ascending: filter === "waiting" })
    .limit(200);
  if (filter === "confirmed") q = q.gte("decided_at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  const { data, error } = await q;
  if (error) return { ready: false, items: [], counts };
  const rows = ((data ?? []) as ConfirmationRow[]).filter((r) => inboxFilterFor(r) === filter || (filter === "rejected" && r.state === "rejected"));

  const ids = Array.from(new Set(rows.flatMap((r) => [r.asked_by, r.decided_by, r.fallback_by]).filter((x): x is string => Boolean(x))));
  const names = new Map<string, string>();
  await Promise.all(
    ids.map(async (id) => {
      const s = await lookupActorSnapshot(db, tenantId, id).catch(() => null);
      if (s?.name) names.set(id, s.name);
    }),
  );
  const now = new Date();
  const name = (id: string | null) => (id ? (names.get(id) ?? "Staff") : null);
  return {
    ready: true,
    counts,
    items: rows.map((r) => ({
      id: r.id,
      filter,
      state: r.state,
      mode: r.mode,
      amount: Number(r.amount),
      method: r.method,
      place: r.place,
      reference: r.reference,
      guestName: r.guest_name,
      roomCode: r.room_code,
      confirmationCode: r.confirmation_code,
      reservationId: r.reservation_id,
      askedBy: name(r.asked_by),
      askedAt: r.asked_at,
      ago: agoText(r.asked_at, now),
      decidedBy: name(r.decided_by),
      decidedAt: r.decided_at,
      reason: r.reason,
      fallbackUsed: r.fallback_used,
      fallbackBy: name(r.fallback_by),
      settledAt: r.settled_at,
      reversed: Boolean(r.reversal_line_id) || (r.source === "event_payment" && r.state === "rejected"),
    })),
  };
}

/** The person's membership, for "may they confirm?". */
export async function confirmerOf(db: SupabaseClient, tenantId: string, userId: string) {
  const { data } = await db
    .schema("hotel")
    .from("memberships")
    .select("role,department_role,staff_level")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();
  return {
    userId,
    role: (data?.role as string | undefined) ?? null,
    departmentRole: (data?.department_role as string | null | undefined) ?? null,
    staffLevel: (data?.staff_level as string | null | undefined) ?? null,
  };
}
