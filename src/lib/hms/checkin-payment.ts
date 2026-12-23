import type { SupabaseClient } from "@supabase/supabase-js";
import { requireMoneyShift } from "@/lib/hms/shifts/money-shift";
import { verifyPersonalApproval, logFailedApproval } from "@/lib/hms/approvals";
import { setApprover, takeOfflineApproval } from "@/lib/hms/attribution";
import { recordAudit } from "@/lib/hms/audit";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { recordDeposit } from "@/lib/hms/folio-deposits";
import { resolvePosTerminalForPayment } from "@/lib/hms/pos-terminals";
import { loadCheckInPaymentRules } from "@/lib/hms/checkin-rules";
import { CHECKIN_PAYMENT_REFERENCE, dueForReservation, type DueReservation } from "@/lib/hms/checkin-due";
import { gatePayment, linkPaymentConfirmation, type ConfirmContext, type ConfirmLink } from "@/lib/hms/payment-confirmation";
import type { ConfirmationStatus } from "@/lib/hms/payment-confirmation-shared";
import {
  canOverrideCheckInPayment,
  overrideWho,
  type CheckInAmountDue,
  type CheckInPayment,
  type CheckInPaymentRules,
} from "@/lib/hms/checkin-payment-shared";

/*
 * Payment before check-in (CP-5), server side only: this file reaches approvals.ts, so it must never be
 * imported by browser code.
 *
 * Two steps. decideCheckInPayment runs before anything is saved: is what is due paid (counting what the desk
 * takes now), or did someone allowed let the guest in without it? recordCheckInPayment runs once the stay
 * exists: the money taken at the desk is recorded as a held deposit marked "Check-in", and at check-in
 * applyDepositsToFolio moves it onto the bill like any other deposit. The HMS records payments only; it never
 * takes them.
 */

export { checkInPaymentSchema, checkInPaymentFields, type CheckInPayment } from "@/lib/hms/checkin-payment-shared";
export { CHECKIN_PAYMENT_REFERENCE, depositsPaidFor, dueForReservation, offlineDue, stayTotalOf, type DueReservation } from "@/lib/hms/checkin-due";

type Approver = { userId: string; name: string };

export type PaymentRefusal = {
  ok: false;
  status: number;
  /** awaiting_confirmation: the money waits for accounting (CP-9); `confirmation` says where it stands. */
  code: "payment_due" | "awaiting_confirmation" | "no_open_shift";
  error: string;
  due: CheckInAmountDue;
  requiresApproval: boolean;
  reasonRequired: boolean;
  confirmation?: ConfirmationStatus;
};

export type PaymentDecision = {
  ok: true;
  before: CheckInAmountDue;
  /** What the desk took in the dialog (0 when nothing). */
  offered: number;
  shortAfterPayment: number;
  payment: CheckInPayment | null;
  terminal: { id: string; name: string } | null;
  overriddenBy: Approver | null;
  reason: string | null;
  /** For Needs attention: an offline check-in that went in short. */
  flag: string | null;
  tookOffline: boolean;
  /** Accounting confirmation for the money taken now, tied to the deposit once it is recorded. */
  confirmLink: ConfirmLink | null;
  confirmContext: ConfirmContext | null;
};

export type SettleResult =
  | { ok: true; due: CheckInAmountDue; paidNow: number; overriddenBy: Approver | null; flag: string | null }
  | PaymentRefusal;

/** The body fields a refusal adds, for the dialog. */
export const refusalBody = (r: PaymentRefusal) => ({
  due: r.due,
  requiresApproval: r.requiresApproval,
  reasonRequired: r.reasonRequired,
  ...(r.confirmation ? { confirmation: r.confirmation } : {}),
});

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const round = (n: number) => Math.round(n * 100) / 100;

type DecideArgs = {
  service: SupabaseClient;
  tenantId: string;
  userId: string;
  signedInRole: string | null | undefined;
  payment?: CheckInPayment;
  approvalPin?: string;
  overrideReason?: string;
  overridePayment?: boolean;
  /** The check-in was done on a device with no connection: it stands, and a shortfall is flagged. */
  tookOffline?: boolean;
  rules: CheckInPaymentRules;
  /** What is due before anything is taken now. */
  before: CheckInAmountDue;
  /** Who the money is for and the desk's answer while it waits for accounting (CP-9). */
  confirm?: Omit<ConfirmContext, "place">;
};

/**
 * Step one, before anything is saved. Nothing is recorded here, so a refusal leaves nothing behind.
 */
export async function decideCheckInPayment(args: DecideArgs): Promise<PaymentDecision | PaymentRefusal> {
  const { service, tenantId, rules, before } = args;
  // Money the desk took is recorded even when nothing is due yet: a deposit on the check-in form.
  const offered = args.payment && args.payment.amount > 0 ? round(args.payment.amount) : 0;
  const shortAfterPayment = Math.max(0, round(before.short - offered));
  const reason = args.overrideReason?.trim() || "";

  const refuse = (error: string, requiresApproval: boolean): PaymentRefusal => ({
    ok: false,
    status: requiresApproval ? 402 : 400,
    code: "payment_due",
    error,
    due: before,
    requiresApproval,
    reasonRequired: rules.overrideReasonRequired,
  });

  let terminal: { id: string; name: string } | null = null;
  if (offered > 0 && args.payment) {
    const t = await resolvePosTerminalForPayment(service, tenantId, args.payment.method, args.payment.posTerminalId ?? null);
    if (!t.ok) return refuse(t.error, false);
    terminal = t.terminal;
    // Cash goes into the person's drawer: their shift (or the desk's shared drawer) must be open first.
    if (args.payment.method === "cash" && !args.tookOffline) {
      const shift = await requireMoneyShift(service, tenantId, args.userId, { desk: true });
      if (!shift.ok) return { ...refuse(shift.error, false), status: 409, code: "no_open_shift" };
    }
  }

  let overriddenBy: Approver | null = null;
  let flag: string | null = null;
  if (shortAfterPayment > 0) {
    const offline = takeOfflineApproval(service);
    const offlineApprover = offline?.approver ?? null;
    if (offlineApprover) {
      // Checked on the device; the server checks again that this person may approve this.
      const { data: m } = await service
        .schema("hotel")
        .from("memberships")
        .select("role,department_role,staff_level")
        .eq("tenant_id", tenantId)
        .eq("user_id", offlineApprover.userId)
        .maybeSingle();
      const allowed =
        m && canOverrideCheckInPayment(rules, { role: m.role as string, departmentRole: m.department_role as string | null, staffLevel: m.staff_level as string | null });
      if (allowed) {
        overriddenBy = offlineApprover;
        setApprover(service, offlineApprover);
        await recordAudit(service, { tenantId, action: "approval_granted", entityType: "approval", entityId: offlineApprover.userId, approver: offlineApprover, after: { offline: true } });
      } else if (args.tookOffline) {
        flag = `${offlineApprover.name} let this guest in on the offline desk ${naira(shortAfterPayment)} short, but can't approve that under the hotel's payment rule.`;
      }
    }
    if (!overriddenBy && !flag && args.overridePayment && (args.signedInRole === "owner" || args.signedInRole === "admin")) {
      // An owner or admin at the desk approves for themselves, like other manager approvals.
      overriddenBy = { userId: args.userId, name: "Owner or admin at the desk" };
    }
    if (!overriddenBy && !flag && args.approvalPin) {
      const approver = await verifyPersonalApproval(service, tenantId, args.approvalPin, (p) => canOverrideCheckInPayment(rules, p));
      if (approver) overriddenBy = approver;
      else {
        await logFailedApproval(service, tenantId);
        if (!args.tookOffline) return refuse(`That PIN can't approve this. Ask ${overrideWho(rules)}.`, true);
      }
    }
    if (!overriddenBy && !flag) {
      if (!args.tookOffline) {
        return refuse(
          `${naira(before.required)} is due before check-in and ${naira(before.paid + offered)} is paid. Take the other ${naira(shortAfterPayment)}, or ask ${overrideWho(rules)} to approve with their PIN.`,
          true,
        );
      }
      flag = `This guest was checked in on a device with no connection ${naira(shortAfterPayment)} short of the ${naira(before.required)} due before check-in. Collect it or have it approved.`;
    }
    if (overriddenBy && rules.overrideReasonRequired && !reason && !args.tookOffline) {
      return refuse("Give a reason for checking this guest in without the amount due.", true);
    }
  }

  // Accounting confirmation (CP-9): last, so the desk only waits once everything else is in order.
  let confirmLink: ConfirmLink | null = null;
  const confirmContext: ConfirmContext | null = offered > 0 && args.payment ? { ...(args.confirm ?? {}), place: "check_in" } : null;
  if (confirmContext && args.payment) {
    const gate = await gatePayment(service, {
      tenantId,
      userId: args.userId,
      signedInRole: args.signedInRole,
      method: args.payment.method,
      amount: offered,
      reference: args.payment.reference?.trim() || null,
      tookOffline: Boolean(args.tookOffline),
      ctx: confirmContext,
    });
    if (!gate.ok) {
      return {
        ok: false,
        status: gate.status,
        code: "awaiting_confirmation",
        error: gate.error,
        due: before,
        requiresApproval: false,
        reasonRequired: rules.overrideReasonRequired,
        confirmation: gate.confirmation,
      };
    }
    confirmLink = gate.link;
  }

  return {
    ok: true,
    before,
    offered,
    shortAfterPayment,
    payment: offered > 0 ? (args.payment ?? null) : null,
    terminal,
    overriddenBy,
    reason: reason || null,
    flag,
    tookOffline: Boolean(args.tookOffline),
    confirmLink,
    confirmContext,
  };
}

/**
 * Step two, once the stay exists: records the money taken at the desk as a held "Check-in" deposit and logs
 * any override. Returns an error only when the money couldn't be recorded.
 */
export async function recordCheckInPayment(
  service: SupabaseClient,
  args: {
    tenantId: string;
    userId: string;
    reservation: { id: string; confirmation_code?: string | null };
    decision: PaymentDecision;
    /** Walk-ins: the guest and room are known only once the stay is made. */
    guestName?: string | null;
    roomCode?: string | null;
  },
): Promise<{ ok: true; paidNow: number } | { ok: false; error: string }> {
  const { tenantId, userId, reservation, decision: d } = args;
  let paidNow = 0;
  if (d.offered > 0 && d.payment) {
    const ref = d.payment.reference?.trim();
    const recorded = await recordDeposit(service, {
      tenantId,
      reservationId: reservation.id,
      confirmationCode: reservation.confirmation_code ?? "",
      amount: d.offered,
      method: d.payment.method,
      reference: ref ? `${CHECKIN_PAYMENT_REFERENCE}: ${ref}` : CHECKIN_PAYMENT_REFERENCE,
      userId,
      posTerminal: d.terminal,
      noShiftOk: d.tookOffline,
    });
    const linkConfirmation = async (depositId: string | null) => {
      if (!d.confirmLink || !d.confirmContext || !d.payment) return;
      const ctx = d.confirmContext;
      await linkPaymentConfirmation(service, {
        tenantId,
        userId,
        link: d.confirmLink,
        sourceId: depositId,
        method: d.payment.method,
        amount: d.offered,
        reference: ref || null,
        ctx: {
          ...ctx,
          reservationId: reservation.id,
          confirmationCode: reservation.confirmation_code ?? ctx.confirmationCode ?? null,
          guestName: args.guestName ?? ctx.guestName ?? null,
          roomCode: args.roomCode ?? ctx.roomCode ?? null,
        },
      });
    };
    if (!recorded.ok) {
      // The guest still goes in (the route warns the desk). A payment accounting already looked at stays tied
      // to the stay, so it isn't left in their list with nobody to point it at.
      if (d.confirmLink?.rowId) await linkConfirmation(null);
      return { ok: false, error: recorded.error };
    }
    paidNow = d.offered;
    await writeAuditLog({
      tenantId,
      actorUserId: userId,
      action: "checkin_payment_taken",
      entityType: "reservation",
      entityId: reservation.id,
      before: { required: d.before.required, paid: d.before.paid },
      after: { amount: d.offered, method: d.payment.method, pos_terminal: d.terminal?.name ?? null, deposit_id: recorded.id },
    });
    await linkConfirmation(recorded.id ?? null);
  }
  if (d.overriddenBy) {
    await writeAuditLog({
      tenantId,
      actorUserId: userId,
      action: "checkin_payment_override",
      entityType: "reservation",
      entityId: reservation.id,
      before: { required: d.before.required, paid: round(d.before.paid + paidNow), short: d.shortAfterPayment },
      after: { approved_by: d.overriddenBy.userId, approver_name: d.overriddenBy.name, reason: d.reason, ...(d.tookOffline ? { taken_offline: true } : {}) },
    });
  }
  return { ok: true, paidNow };
}

/**
 * Both steps for a stay that already exists (checking in a booking). Call it after every other check has
 * passed and right before the guest is marked checked in.
 */
export async function settleCheckInPayment(
  args: Omit<DecideArgs, "rules" | "before"> & { reservation: DueReservation; rules?: CheckInPaymentRules },
): Promise<SettleResult> {
  const rules = args.rules ?? (await loadCheckInPaymentRules(args.service, args.tenantId));
  const before = await dueForReservation(args.service, args.tenantId, args.reservation, rules);
  const decision = await decideCheckInPayment({ ...args, rules, before });
  if (!decision.ok) return decision;
  const recorded = await recordCheckInPayment(args.service, { tenantId: args.tenantId, userId: args.userId, reservation: args.reservation, decision });
  if (!recorded.ok) {
    return { ok: false, status: 400, code: "payment_due", error: recorded.error, due: before, requiresApproval: false, reasonRequired: rules.overrideReasonRequired };
  }
  return {
    ok: true,
    due: { ...before, paid: round(before.paid + recorded.paidNow), short: decision.shortAfterPayment },
    paidNow: recorded.paidNow,
    overriddenBy: decision.overriddenBy,
    flag: decision.flag,
  };
}
