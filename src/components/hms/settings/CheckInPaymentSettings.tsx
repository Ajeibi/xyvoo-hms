"use client";

import { useState } from "react";
import { Wallet } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  DUE_KIND_LABEL,
  DUE_KINDS,
  OVERRIDE_ROLE_LABEL,
  OVERRIDE_ROLES,
  checkinAmountDue,
  describeDueRule,
  type CheckInPaymentRules,
  type DueKind,
  type OverrideRole,
} from "@/lib/hms/checkin-payment-shared";
import { cn } from "@/lib/utils";

type Props = { slug: string; initial: CheckInPaymentRules; columnsReady: boolean };

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

const same = (a: CheckInPaymentRules, b: CheckInPaymentRules) =>
  a.dueKind === b.dueKind &&
  a.dueValue === b.dueValue &&
  a.countBookingDeposits === b.countBookingDeposits &&
  a.companyBilledExempt === b.companyBilledExempt &&
  a.overrideReasonRequired === b.overrideReasonRequired &&
  a.overrideRoles.length === b.overrideRoles.length &&
  a.overrideRoles.every((r) => b.overrideRoles.includes(r));

const EXAMPLE = { stayTotal: 100_000, nights: 4, bookingDeposit: 20_000 };

/** Settings > Check-in & payment rules > Payment at check-in (CP-6). Owner and admin only. */
export function CheckInPaymentSettings({ slug, initial, columnsReady }: Props) {
  const [base, setBase] = useState<CheckInPaymentRules>(initial);
  const [rules, setRules] = useState<CheckInPaymentRules>(initial);
  const [busy, setBusy] = useState(false);
  const dirty = !same(base, rules);
  const set = <K extends keyof CheckInPaymentRules>(k: K, v: CheckInPaymentRules[K]) => setRules((r) => ({ ...r, [k]: v }));
  const needsValue = rules.dueKind === "fixed" || rules.dueKind === "percent";

  const example = checkinAmountDue(rules, EXAMPLE, 0);
  const withDeposit = checkinAmountDue(rules, EXAMPLE, EXAMPLE.bookingDeposit);

  function toggleRole(role: OverrideRole, on: boolean) {
    setRules((r) => ({ ...r, overrideRoles: OVERRIDE_ROLES.filter((x) => (x === role ? on : r.overrideRoles.includes(x))) }));
  }

  async function save() {
    if (needsValue && !(rules.dueValue > 0)) {
      toastError("Not saved", "Enter how much must be paid.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/hotel/settings/checkin-rules/payment", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, ...rules }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Not saved", json.error ?? "Try again.");
        return;
      }
      const next = json.rules as CheckInPaymentRules;
      setBase(next);
      setRules(next);
      toastSuccess("Payment at check-in saved");
    } finally {
      setBusy(false);
    }
  }

  return (
    <HmsCard
      icon={Wallet}
      meaning="money"
      title="Payment at check-in"
      description="What a guest must have paid before they get a key. This is separate from the booking deposit, which is what you ask for when a booking is made."
    >
      <div className="space-y-6">
        {!columnsReady ? (
          <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            This rule can&apos;t be saved yet: the database update for it hasn&apos;t been run. Until then nothing has to be paid before check-in.
          </p>
        ) : null}

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-900">Due before check-in</legend>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              <span>Amount</span>
              <select
                className="min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                value={rules.dueKind}
                disabled={busy}
                onChange={(e) => {
                  const kind = e.target.value as DueKind;
                  setRules((r) => ({ ...r, dueKind: kind, dueValue: kind === "percent" ? Math.min(100, r.dueValue || 50) : kind === "fixed" ? r.dueValue : 0 }));
                }}
              >
                {DUE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {DUE_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            {needsValue ? (
              <label className="flex flex-col gap-1 text-sm text-slate-700">
                <span>{rules.dueKind === "percent" ? "Percent of the stay" : "Amount (₦)"}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={rules.dueKind === "percent" ? 100 : undefined}
                  step={rules.dueKind === "percent" ? 1 : 100}
                  className="min-h-10 w-40 rounded-xl border border-slate-300 px-3 text-sm"
                  value={rules.dueValue || ""}
                  disabled={busy}
                  onChange={(e) => set("dueValue", Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
            ) : null}
          </div>
          <p className="text-xs text-slate-600">{describeDueRule(rules, naira)}.</p>
        </fieldset>

        <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950" aria-live="polite">
          <p className="font-medium">Example</p>
          {rules.dueKind === "none" ? (
            <p>A {naira(EXAMPLE.stayTotal)} stay can be checked in with nothing paid.</p>
          ) : (
            <>
              <p>
                A {naira(EXAMPLE.stayTotal)} stay ({EXAMPLE.nights} nights) needs {naira(example.required)} before check-in.
              </p>
              <p>
                If the guest paid a {naira(EXAMPLE.bookingDeposit)} deposit when booking, the desk asks for{" "}
                {naira(withDeposit.short)} more{rules.countBookingDeposits ? "" : " (booking deposits don't count)"}.
              </p>
              {rules.companyBilledExempt ? <p>A guest whose bill goes to a company pays nothing at the desk.</p> : null}
            </>
          )}
        </div>

        <div className="space-y-3">
          <label className="flex items-start gap-3 text-sm text-slate-800">
            <input type="checkbox" className="mt-0.5 h-5 w-5" disabled={busy} checked={rules.countBookingDeposits} onChange={(e) => set("countBookingDeposits", e.target.checked)} />
            <span>
              Booking deposits count towards it
              <span className="block text-xs text-slate-600">Money paid when the booking was made is taken off what is due.</span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm text-slate-800">
            <input type="checkbox" className="mt-0.5 h-5 w-5" disabled={busy} checked={rules.companyBilledExempt} onChange={(e) => set("companyBilledExempt", e.target.checked)} />
            <span>
              Company-billed guests pay nothing at check-in
              <span className="block text-xs text-slate-600">Stays settled by company billing (direct bill) skip this rule.</span>
            </span>
          </label>
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-900">Who may let a guest in without it</legend>
          <p className="text-xs text-slate-600">They approve with their own PIN at the desk. Each approval is logged with who asked and who approved.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {OVERRIDE_ROLES.map((r) => (
              <label key={r} className={cn("flex items-center gap-3 text-sm text-slate-800", r === "admin" && "text-slate-500")}>
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  disabled={busy || r === "admin"}
                  title={r === "admin" ? "Owners and admins can always approve." : undefined}
                  checked={r === "admin" || rules.overrideRoles.includes(r)}
                  onChange={(e) => toggleRole(r, e.target.checked)}
                />
                <span>
                  {OVERRIDE_ROLE_LABEL[r]}
                  {r === "admin" ? " (always)" : ""}
                </span>
              </label>
            ))}
          </div>
          <label className="flex items-center gap-3 text-sm text-slate-800">
            <input type="checkbox" className="h-5 w-5" disabled={busy} checked={rules.overrideReasonRequired} onChange={(e) => set("overrideReasonRequired", e.target.checked)} />
            <span>They must give a reason</span>
          </label>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={hmsButton.primary} disabled={!dirty || busy || !columnsReady} onClick={() => void save()}>
            {busy ? "Saving…" : "Save payment rule"}
          </button>
          <button type="button" className={hmsButton.secondary} disabled={!dirty || busy} onClick={() => setRules(base)}>
            Undo changes
          </button>
        </div>
      </div>
    </HmsCard>
  );
}
