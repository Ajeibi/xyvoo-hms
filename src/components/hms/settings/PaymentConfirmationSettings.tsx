"use client";

import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  CONFIRMER_ROLE_LABEL,
  CONFIRMER_ROLES,
  CONFIRM_METHOD_LABEL,
  CONFIRM_METHODS,
  CONFIRM_MODE_LABEL,
  CONFIRM_MODES,
  CONFIRM_PLACE_LABEL,
  CONFIRM_PLACES,
  RECOMMEND_LATER_PLACES,
  FALLBACK_MODE_LABEL,
  FALLBACK_MODES,
  FALLBACK_ROLE_LABEL,
  FALLBACK_ROLES,
  modeFor,
  modeKey,
  type ConfirmMethod,
  type ConfirmMode,
  type ConfirmBasePlace,
  type ConfirmerRole,
  type FallbackRole,
  type PaymentConfirmationRules,
} from "@/lib/hms/payment-confirmation-shared";
import { cn } from "@/lib/utils";

type Props = { slug: string; initial: PaymentConfirmationRules; ready: boolean };

const select = "min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm";

/** The full grid, so "changed from the default" compares the same way on both sides. */
function fullModes(rules: PaymentConfirmationRules): Record<string, ConfirmMode> {
  return Object.fromEntries(CONFIRM_METHODS.flatMap((m) => CONFIRM_PLACES.map((p) => [modeKey(m, p), modeFor(rules, m, p)])));
}

const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x) => b.includes(x));

const same = (a: PaymentConfirmationRules, b: PaymentConfirmationRules) => {
  const ma = fullModes(a);
  const mb = fullModes(b);
  return (
    Object.keys(ma).every((k) => ma[k] === mb[k]) &&
    a.fallbackMode === b.fallbackMode &&
    a.fallbackAfterMinutes === b.fallbackAfterMinutes &&
    (a.accountingHours?.start ?? "") === (b.accountingHours?.start ?? "") &&
    (a.accountingHours?.end ?? "") === (b.accountingHours?.end ?? "") &&
    sameList(a.fallbackRoles, b.fallbackRoles) &&
    sameList(a.confirmerRoles, b.confirmerRoles) &&
    a.rejectBlocksCheckout === b.rejectBlocksCheckout
  );
};

/** Settings > Check-in & payment rules > Payment confirmation (CP-11). Owner and admin only. */
export function PaymentConfirmationSettings({ slug, initial, ready }: Props) {
  const [base, setBase] = useState<PaymentConfirmationRules>(initial);
  const [rules, setRules] = useState<PaymentConfirmationRules>(initial);
  const [busy, setBusy] = useState(false);
  const dirty = !same(base, rules);
  const set = <K extends keyof PaymentConfirmationRules>(k: K, v: PaymentConfirmationRules[K]) => setRules((r) => ({ ...r, [k]: v }));

  function setMode(method: ConfirmMethod, place: ConfirmBasePlace, mode: ConfirmMode) {
    setRules((r) => ({ ...r, modes: { ...fullModes(r), [modeKey(method, place)]: mode } }));
  }
  function toggleFallbackRole(role: FallbackRole, on: boolean) {
    setRules((r) => ({ ...r, fallbackRoles: FALLBACK_ROLES.filter((x) => (x === role ? on : r.fallbackRoles.includes(x))) }));
  }
  function toggleConfirmer(role: ConfirmerRole, on: boolean) {
    setRules((r) => ({ ...r, confirmerRoles: CONFIRMER_ROLES.filter((x) => (x === role ? on : r.confirmerRoles.includes(x))) }));
  }

  async function save() {
    if (rules.accountingHours && rules.accountingHours.start === rules.accountingHours.end) {
      toastError("Not saved", "Accounting can't start and finish at the same time.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/hotel/settings/checkin-rules/confirmation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, ...rules, modes: fullModes(rules) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Not saved", json.error ?? "Try again.");
        return;
      }
      const next = json.rules as PaymentConfirmationRules;
      setBase(next);
      setRules(next);
      toastSuccess("Payment confirmation saved");
    } finally {
      setBusy(false);
    }
  }

  return (
    <HmsCard
      icon={ClipboardCheck}
      meaning="money"
      title="Payment confirmation"
      description="Which payments accounting must confirm, and what the desk does while it waits. Accounting confirms in Accounts → Awaiting confirmation."
    >
      <div className="space-y-6">
        {!ready ? (
          <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            These rules can&apos;t be saved yet: the database update for them hasn&apos;t been run. Until then no payment waits for accounting.
          </p>
        ) : null}

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-900">When accounting confirms</legend>
          <p className="text-xs text-slate-600">
            &quot;{CONFIRM_MODE_LABEL.before}&quot; makes the desk wait for accounting. &quot;{CONFIRM_MODE_LABEL.later}&quot; lets the desk carry on; accounting checks it afterwards.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] border-separate border-spacing-y-2 text-sm">
              <thead>
                <tr className="text-left text-slate-600">
                  <th scope="col" className="pr-3 font-medium">
                    Payment
                  </th>
                  {CONFIRM_PLACES.map((p) => (
                    <th key={p} scope="col" className="pr-3 font-medium">
                      {CONFIRM_PLACE_LABEL[p]}
                      {RECOMMEND_LATER_PLACES.includes(p) ? <span className="block text-xs font-normal text-slate-500">Recommended: {CONFIRM_MODE_LABEL.later.toLowerCase()}</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CONFIRM_METHODS.map((m) => (
                  <tr key={m}>
                    <th scope="row" className="pr-3 text-left font-medium text-slate-800">
                      {CONFIRM_METHOD_LABEL[m]}
                    </th>
                    {CONFIRM_PLACES.map((p) => (
                      <td key={p} className="pr-3">
                        <select
                          aria-label={`${CONFIRM_METHOD_LABEL[m]} at ${CONFIRM_PLACE_LABEL[p]}`}
                          className={cn(select, "w-full")}
                          disabled={busy}
                          value={modeFor(rules, m, p)}
                          onChange={(e) => setMode(m, p, e.target.value as ConfirmMode)}
                        >
                          {CONFIRM_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {CONFIRM_MODE_LABEL[mode]}
                            </option>
                          ))}
                        </select>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-900">Who confirms</legend>
          <p className="text-xs text-slate-600">Owners and admins can always confirm.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {CONFIRMER_ROLES.map((r) => (
              <label key={r} className="flex items-center gap-3 text-sm text-slate-800">
                <input type="checkbox" className="h-5 w-5" disabled={busy} checked={rules.confirmerRoles.includes(r)} onChange={(e) => toggleConfirmer(r, e.target.checked)} />
                <span>{CONFIRMER_ROLE_LABEL[r]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-900">If accounting doesn&apos;t answer</legend>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              <span>Then</span>
              <select className={select} disabled={busy} value={rules.fallbackMode} onChange={(e) => set("fallbackMode", e.target.value as PaymentConfirmationRules["fallbackMode"])}>
                {FALLBACK_MODES.map((f) => (
                  <option key={f} value={f}>
                    {FALLBACK_MODE_LABEL[f]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              <span>After (minutes)</span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={240}
                className="min-h-10 w-28 rounded-xl border border-slate-300 px-3 text-sm"
                disabled={busy}
                value={rules.fallbackAfterMinutes || ""}
                onChange={(e) => set("fallbackAfterMinutes", Math.min(240, Math.max(1, Math.round(Number(e.target.value) || 1))))}
              />
            </label>
          </div>

          <label className="flex items-center gap-3 text-sm text-slate-800">
            <input
              type="checkbox"
              className="h-5 w-5"
              disabled={busy}
              checked={rules.accountingHours !== null}
              onChange={(e) => set("accountingHours", e.target.checked ? { start: "08:00", end: "18:00" } : null)}
            />
            <span>
              Accounting works set hours
              <span className="block text-xs text-slate-600">Outside them the desk doesn&apos;t wait: it goes straight to the step above.</span>
            </span>
          </label>
          {rules.accountingHours ? (
            <div className="flex flex-wrap items-end gap-3 pl-8">
              <label className="flex flex-col gap-1 text-sm text-slate-700">
                <span>From</span>
                <input
                  type="time"
                  className="min-h-10 rounded-xl border border-slate-300 px-3 text-sm"
                  disabled={busy}
                  value={rules.accountingHours.start}
                  onChange={(e) => set("accountingHours", { start: e.target.value, end: rules.accountingHours?.end ?? "18:00" })}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-slate-700">
                <span>To</span>
                <input
                  type="time"
                  className="min-h-10 rounded-xl border border-slate-300 px-3 text-sm"
                  disabled={busy}
                  value={rules.accountingHours.end}
                  onChange={(e) => set("accountingHours", { start: rules.accountingHours?.start ?? "08:00", end: e.target.value })}
                />
              </label>
            </div>
          ) : null}
        </fieldset>

        {rules.fallbackMode === "manager" ? (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-slate-900">Who counts as a manager</legend>
            <p className="text-xs text-slate-600">They approve with their own PIN at the desk. Each approval is logged.</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {FALLBACK_ROLES.map((r) => (
                <label key={r} className={cn("flex items-center gap-3 text-sm text-slate-800", r === "admin" && "text-slate-500")}>
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    disabled={busy || r === "admin"}
                    title={r === "admin" ? "Owners and admins can always approve." : undefined}
                    checked={r === "admin" || rules.fallbackRoles.includes(r)}
                    onChange={(e) => toggleFallbackRole(r, e.target.checked)}
                  />
                  <span>
                    {FALLBACK_ROLE_LABEL[r]}
                    {r === "admin" ? " (always)" : ""}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        <label className="flex items-start gap-3 text-sm text-slate-800">
          <input type="checkbox" className="mt-0.5 h-5 w-5" disabled={busy} checked={rules.rejectBlocksCheckout} onChange={(e) => set("rejectBlocksCheckout", e.target.checked)} />
          <span>
            A rejected payment stops checkout until it is paid again
            <span className="block text-xs text-slate-600">Owners and admins can still check the guest out.</span>
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={hmsButton.primary} disabled={!dirty || busy || !ready} onClick={() => void save()}>
            {busy ? "Saving…" : "Save payment confirmation"}
          </button>
          <button type="button" className={hmsButton.secondary} disabled={!dirty || busy} onClick={() => setRules(base)}>
            Undo changes
          </button>
        </div>
      </div>
    </HmsCard>
  );
}
