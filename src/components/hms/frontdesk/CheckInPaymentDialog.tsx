"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, hmsInput } from "@/components/hms/hms-ui";
import { PosTerminalSelect } from "@/components/hms/frontdesk/PosTerminalSelect";
import {
  CHECKIN_PAY_METHODS,
  CHECKIN_PAY_METHOD_LABEL,
  type CheckInAmountDue,
  type CheckInPayMethod,
  type CheckInPayment,
} from "@/lib/hms/checkin-payment-shared";
import type { ConfirmationStatus, FallbackMode } from "@/lib/hms/payment-confirmation-shared";
import { PaymentConfirmationWait } from "@/components/hms/frontdesk/PaymentConfirmationWait";
import { NoShiftLink } from "@/components/hms/shifts/no-shift";

/**
 * What the check-in route sends back when the amount due before check-in isn't paid (code "payment_due"), or when
 * the payment taken waits for accounting (code "awaiting_confirmation", with `confirmation`).
 */
export type CheckInPaymentRefusal = {
  error: string;
  due: CheckInAmountDue;
  requiresApproval: boolean;
  reasonRequired: boolean;
  confirmation?: ConfirmationStatus;
  code?: string;
};

/** What the dialog adds to the check-in request when the desk tries again. */
export type CheckInPaymentExtra = {
  checkInPayment?: CheckInPayment;
  approvalPin?: string;
  overrideReason?: string;
  overridePayment?: boolean;
  paymentConfirmationId?: string;
  confirmationFallback?: FallbackMode;
  fallbackPin?: string;
};

/** The fields the dialog may add; a retry drops the old ones before adding the new. */
export const CHECKIN_PAYMENT_EXTRA_KEYS = [
  "checkInPayment",
  "approvalPin",
  "overrideReason",
  "overridePayment",
  "paymentConfirmationId",
  "confirmationFallback",
  "fallbackPin",
] as const;

export function isPaymentDueRefusal(data: unknown): data is CheckInPaymentRefusal & { code: "payment_due" | "awaiting_confirmation" | "no_open_shift" } {
  const code = data && typeof data === "object" ? (data as { code?: string }).code : undefined;
  // "no_open_shift": cash taken at check-in with no money shift open. The dialog stays, with a link to open it.
  return Boolean((code === "payment_due" || code === "awaiting_confirmation" || code === "no_open_shift") && (data as { due?: unknown }).due);
}

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/**
 * "Due before check-in": shown when the check-in route refuses because the hotel's payment rule isn't met.
 * The desk records the money taken (cash, card machine or transfer; the HMS never takes it), or someone the
 * hotel allows approves checking the guest in without it.
 */
export function CheckInPaymentDialog({
  slug,
  refusal,
  busy,
  onCancel,
  onSubmit,
}: {
  slug: string;
  refusal: CheckInPaymentRefusal | null;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (extra: CheckInPaymentExtra) => void;
}) {
  const ids = useId();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<CheckInPayMethod>("cash");
  const [reference, setReference] = useState("");
  const [terminalId, setTerminalId] = useState("");
  const [approve, setApprove] = useState(false);
  const [pin, setPin] = useState("");
  const [selfApprove, setSelfApprove] = useState(false);
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  // What the desk sent last: a payment that waits for accounting is sent again with it once accounting answers.
  const lastExtra = useRef<CheckInPaymentExtra>({});
  const [waitDismissed, setWaitDismissed] = useState(false);

  const short = refusal?.due.short ?? 0;
  // Each new refusal fills in what is still owed; the rest of what the desk typed stays.
  useEffect(() => {
    if (refusal) {
      if (!refusal.confirmation) setAmount(refusal.due.short > 0 ? String(refusal.due.short) : "");
      setLocalError(null);
      setWaitDismissed(false);
    }
  }, [refusal]);

  const goAhead = useCallback(
    (args: { paymentConfirmationId: string; confirmationFallback?: FallbackMode; fallbackPin?: string }) => {
      const { paymentConfirmationId: _a, confirmationFallback: _b, fallbackPin: _c, ...rest } = lastExtra.current;
      void _a;
      void _b;
      void _c;
      const extra: CheckInPaymentExtra = { ...rest, ...args };
      onSubmit(extra);
    },
    [onSubmit],
  );

  if (!refusal) return null;
  const waiting = refusal.confirmation && !waitDismissed ? refusal.confirmation : null;
  if (waiting) {
    return (
      <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Payment waiting for accounting</DialogTitle>
            <DialogDescription>The hotel wants this payment confirmed by accounting before the guest checks in.</DialogDescription>
          </DialogHeader>
          <PaymentConfirmationWait
            slug={slug}
            initial={waiting}
            busy={busy}
            serverError={waiting.state === "awaiting" && refusal.error && !/waiting for accounting/i.test(refusal.error) ? refusal.error : null}
            onGoAhead={goAhead}
            onBack={() => setWaitDismissed(true)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  const { due } = refusal;
  const offered = Number(amount) > 0 ? Number(amount) : 0;
  const stillShort = Math.max(0, Math.round((short - offered) * 100) / 100);

  const submit = () => {
    setLocalError(null);
    if (amount.trim() && !(Number(amount) > 0)) return setLocalError("Enter the amount taken, or leave it empty.");
    if (stillShort > 0 && !approve) return setLocalError(`${naira(stillShort)} is still owed. Take it, or have the check-in approved without it.`);
    if (approve && stillShort > 0 && !selfApprove && !pin.trim()) return setLocalError("Enter the approver's PIN.");
    if (approve && stillShort > 0 && refusal.reasonRequired && !reason.trim()) return setLocalError("Give a reason for checking the guest in without the amount due.");
    const extra: CheckInPaymentExtra = {};
    if (offered > 0) {
      extra.checkInPayment = {
        amount: offered,
        method,
        reference: reference.trim() || undefined,
        posTerminalId: method === "pos" ? terminalId || null : null,
      };
    }
    if (approve && stillShort > 0) {
      if (selfApprove) extra.overridePayment = true;
      else extra.approvalPin = pin.trim();
      if (reason.trim()) extra.overrideReason = reason.trim();
    }
    lastExtra.current = extra;
    onSubmit(extra);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Due before check-in: {naira(due.required)}</DialogTitle>
          <DialogDescription>
            Paid {naira(due.paid)} so far. {short > 0 ? `${naira(short)} is still owed.` : "Nothing more is owed."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {refusal.error ? (
            <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
              {refusal.error}
              {refusal.code === "no_open_shift" ? (
                <>
                  {" "}
                  <NoShiftLink slug={slug} />
                </>
              ) : null}
            </p>
          ) : null}

          <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
            <legend className="px-1 font-medium text-slate-900">Take the payment</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`${ids}-amount`} className="mb-1 block font-medium text-slate-800">
                  Amount taken (₦)
                </label>
                <input id={`${ids}-amount`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={hmsInput} />
              </div>
              <div>
                <label htmlFor={`${ids}-method`} className="mb-1 block font-medium text-slate-800">
                  Paid by
                </label>
                <select id={`${ids}-method`} value={method} onChange={(e) => setMethod(e.target.value as CheckInPayMethod)} className={hmsInput}>
                  {CHECKIN_PAY_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {CHECKIN_PAY_METHOD_LABEL[m]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <PosTerminalSelect slug={slug} method={method} value={terminalId} onChange={setTerminalId} id={`${ids}-terminal`} />
            <div>
              <label htmlFor={`${ids}-ref`} className="mb-1 block font-medium text-slate-800">
                Receipt or transfer reference (optional)
              </label>
              <input id={`${ids}-ref`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} className={hmsInput} />
            </div>
            <p className="text-xs text-slate-600">The HMS only records this. Take the money at the till, on the card machine or by transfer first.</p>
          </fieldset>

          {stillShort > 0 || approve ? (
            <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
              <legend className="px-1 font-medium text-slate-900">Check in without the full amount</legend>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} className="mt-0.5" />
                <span>Let this guest in {stillShort > 0 ? `${naira(stillShort)} short` : "short"}, approved by someone allowed to.</span>
              </label>
              {approve ? (
                <>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={selfApprove} onChange={(e) => setSelfApprove(e.target.checked)} className="mt-0.5" />
                    <span>I am the owner or an admin and approve it myself.</span>
                  </label>
                  {!selfApprove ? (
                    <div>
                      <label htmlFor={`${ids}-pin`} className="mb-1 block font-medium text-slate-800">
                        Approver&apos;s PIN
                      </label>
                      <input
                        id={`${ids}-pin`}
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                        maxLength={12}
                        className={hmsInput}
                      />
                    </div>
                  ) : null}
                  <div>
                    <label htmlFor={`${ids}-reason`} className="mb-1 block font-medium text-slate-800">
                      Reason{refusal.reasonRequired ? <span className="text-rose-600"> *</span> : " (optional)"}
                    </label>
                    <input id={`${ids}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={hmsInput} />
                  </div>
                </>
              ) : null}
            </fieldset>
          ) : null}

          {localError ? <HmsAlert message={localError} /> : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={submit} disabled={busy}>
            {busy ? "Checking in…" : "Record and check in"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
