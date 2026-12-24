"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HmsAlert, hmsInput } from "@/components/hms/hms-ui";
import { CONFIRM_METHOD_LABEL, type ConfirmationStatus, type FallbackMode } from "@/lib/hms/payment-confirmation-shared";

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });

/** Where the desk waits (CP-12): check-in, checkout, the guest bill or an outlet till. Only the words change. */
export type WaitPlace = "check_in" | "checkout" | "guest_bill" | "outlet" | "event";

const WORDS: Record<
  WaitPlace,
  { before: string; going: string; busy: string; approve: string; pending: string; pendingText: string; managerText: string; opensPending: string; opensManager: string }
> = {
  check_in: {
    before: "before the guest checks in",
    going: "Checking the guest in…",
    busy: "Checking in…",
    approve: "Approve and check in",
    pending: "Check in as pending",
    pendingText: "The guest can check in now as payment pending. The stay and the bill show a warning until accounting confirms.",
    managerText: "can let the guest in now with their PIN. Accounting still checks it later.",
    opensPending: "the guest can check in as pending.",
    opensManager: "can let the guest in with their PIN.",
  },
  checkout: {
    before: "before it goes on the bill and the guest checks out",
    going: "Recording the payment and checking the guest out…",
    busy: "Checking out…",
    approve: "Approve and check out",
    pending: "Record as pending and check out",
    pendingText: "The payment can go on the bill now as pending, and the guest can leave. Accounting still checks it later.",
    managerText: "can approve the payment now with their PIN. Accounting still checks it later.",
    opensPending: "the payment can go on the bill as pending.",
    opensManager: "can approve it with their PIN.",
  },
  guest_bill: {
    before: "before it goes on the guest's bill",
    going: "Recording the payment…",
    busy: "Recording…",
    approve: "Approve and record",
    pending: "Record as pending",
    pendingText: "The payment can go on the bill now as pending. The bill shows a warning until accounting confirms.",
    managerText: "can approve the payment now with their PIN. Accounting still checks it later.",
    opensPending: "the payment can go on the bill as pending.",
    opensManager: "can approve it with their PIN.",
  },
  outlet: {
    before: "before the sale is completed",
    going: "Completing the sale…",
    busy: "Completing…",
    approve: "Approve and complete the sale",
    pending: "Complete the sale as pending",
    pendingText: "The sale can be completed now with the payment pending. Accounting still checks it later.",
    managerText: "can approve the payment now with their PIN. Accounting still checks it later.",
    opensPending: "the sale can be completed as pending.",
    opensManager: "can approve it with their PIN.",
  },
  event: {
    before: "before it goes on the event's bill",
    going: "Recording the payment…",
    busy: "Recording…",
    approve: "Approve and record",
    pending: "Record as pending",
    pendingText: "The payment can go on the event's bill now as pending. Accounting still checks it later.",
    managerText: "can approve the payment now with their PIN. Accounting still checks it later.",
    opensPending: "the payment can go on the bill as pending.",
    opensManager: "can approve it with their PIN.",
  },
};

/**
 * "Waiting for accounting…" (CP-9, CP-12): the desk recorded a payment the hotel wants confirmed before it goes on
 * (check-in, checkout, the guest bill, an outlet sale). Asks the server every few seconds. Once accounting confirms,
 * the action is sent again on its own. When nobody answers in time (or accounting is closed), the hotel's fallback is
 * offered: a manager's PIN, or going ahead as pending. A rejection shows the reason and goes back to the payment.
 */
export function PaymentConfirmationWait({
  slug,
  initial,
  busy,
  serverError,
  onGoAhead,
  onBack,
  place = "check_in",
}: {
  slug: string;
  place?: WaitPlace;
  initial: ConfirmationStatus;
  busy: boolean;
  /** The last refusal's message, e.g. a wrong PIN. */
  serverError: string | null;
  onGoAhead: (args: { paymentConfirmationId: string; confirmationFallback?: FallbackMode; fallbackPin?: string }) => void;
  onBack: () => void;
}) {
  const ids = useId();
  const [status, setStatus] = useState<ConfirmationStatus>(initial);
  const [pin, setPin] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const sentFor = useRef<string | null>(null);

  useEffect(() => setStatus(initial), [initial]);

  // The idle screen lock reloads the page on unlock, which would lose this wait and the guest's details.
  // Hold it off while the wait is on screen (LockScreen reads this mark; locking by hand still works).
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.hmsLockHold = String(Number(el.dataset.hmsLockHold || 0) + 1);
    return () => {
      const left = Number(el.dataset.hmsLockHold || 1) - 1;
      if (left > 0) el.dataset.hmsLockHold = String(left);
      else delete el.dataset.hmsLockHold;
    };
  }, []);

  // Ask where the payment stands every 4 seconds while it waits.
  useEffect(() => {
    if (status.state !== "awaiting") return;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/hotel/payment-confirmations/${status.id}?slug=${encodeURIComponent(slug)}`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { confirmation?: ConfirmationStatus };
        if (!stop && json.confirmation) setStatus(json.confirmation);
        setOffline(false);
      } catch {
        if (!stop) setOffline(true);
      }
    };
    const t = window.setInterval(() => void tick(), 4_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [slug, status.id, status.state]);

  // Confirmed (or a fallback already granted): send the check-in again, once.
  useEffect(() => {
    if ((status.state === "confirmed" || status.state === "pending_fallback") && sentFor.current !== status.id && !busy) {
      sentFor.current = status.id;
      onGoAhead({ paymentConfirmationId: status.id });
    }
  }, [status.state, status.id, busy, onGoAhead]);

  const w = WORDS[place];
  const what = `${naira(status.amount)} ${CONFIRM_METHOD_LABEL[status.method].toLowerCase()}`;

  if (status.state === "rejected") {
    return (
      <div className="space-y-3 text-sm">
        <HmsAlert message={`Accounting rejected the ${what}${status.reason ? `: ${status.reason}` : "."}`} />
        <p className="text-slate-700">Check the payment with the {place === "outlet" ? "customer" : "guest"}, then record it again or take it another way.</p>
        <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
          Back to payment
        </Button>
      </div>
    );
  }

  if (status.state === "confirmed" || status.state === "pending_fallback") {
    return (
      <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {status.state === "confirmed" ? `Accounting confirmed it. ${w.going}` : `Going ahead. ${w.going}`}
      </p>
    );
  }

  const fb = status.fallback;
  const goManager = () => {
    setLocalError(null);
    if (!pin.trim()) return setLocalError("Enter the manager's PIN.");
    onGoAhead({ paymentConfirmationId: status.id, confirmationFallback: "manager", fallbackPin: pin.trim() });
  };

  return (
    <div className="space-y-4 text-sm">
      <p role="status" aria-live="polite" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden />
        <span>
          <span className="font-semibold">Waiting for accounting…</span> They must confirm the {what} {w.before}. This updates on its own.
        </span>
      </p>
      {offline ? <p className="text-amber-800">Can&apos;t reach the server right now. Still trying.</p> : null}

      {fb.open ? (
        <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
          <legend className="px-1 font-medium text-slate-900">
            {fb.why === "after_hours" ? "Accounting is closed" : "Accounting hasn't answered"}
          </legend>
          {status.fallbackMode === "manager" ? (
            <>
              <p className="text-slate-700">
                {status.fallbackWho} {w.managerText}
              </p>
              <div>
                <label htmlFor={`${ids}-pin`} className="mb-1 block font-medium text-slate-800">
                  Manager&apos;s PIN
                </label>
                <input
                  id={`${ids}-pin`}
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={12}
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className={hmsInput}
                />
              </div>
              <Button type="button" onClick={goManager} disabled={busy}>
                {busy ? w.busy : w.approve}
              </Button>
            </>
          ) : (
            <>
              <p className="text-slate-700">{w.pendingText}</p>
              <Button
                type="button"
                onClick={() => onGoAhead({ paymentConfirmationId: status.id, confirmationFallback: "pending" })}
                disabled={busy}
              >
                {busy ? w.busy : w.pending}
              </Button>
            </>
          )}
        </fieldset>
      ) : fb.opensAt ? (
        <p className="text-slate-600">
          If accounting hasn&apos;t answered by {clock(fb.opensAt)},{" "}
          {status.fallbackMode === "manager" ? `${status.fallbackWho} ${w.opensManager}` : w.opensPending}
        </p>
      ) : null}

      {localError ? <HmsAlert message={localError} /> : serverError ? <HmsAlert message={serverError} /> : null}
      <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
        Change the payment
      </Button>
    </div>
  );
}
