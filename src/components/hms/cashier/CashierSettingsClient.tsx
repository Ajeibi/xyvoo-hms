"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Settings } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { cashierApi } from "@/components/hms/cashier/cashier-ui";
import type { CashierSettings } from "@/lib/hms/cashier/settings";

const METHODS = [
  { key: "cash", label: "Cash" },
  { key: "pos", label: "Card machine" },
  { key: "transfer", label: "Bank transfer" },
] as const;

/** Cashier settings: float, tolerance, notes and coins, methods, drops, receipt wording, second approver. Only the head of department, an admin or the owner can save. */
export function CashierSettingsClient({ slug, currency, initial, canEdit }: { slug: string; currency: string; initial: CashierSettings; canEdit: boolean }) {
  const router = useRouter();
  const [s, setS] = useState({
    defaultOpeningFloat: String(initial.defaultOpeningFloat),
    varianceTolerance: String(initial.varianceTolerance),
    denominations: initial.denominations.join(", "),
    paymentMethods: initial.paymentMethods,
    dropRequired: initial.dropRequired,
    dropLimit: initial.dropLimit == null ? "" : String(initial.dropLimit),
    receiptPrefix: initial.receiptPrefix,
    receiptFooter: initial.receiptFooter,
    closeNeedsSecondApprover: initial.closeNeedsSecondApprover,
  });
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    const denominations = s.denominations.split(/[\s,]+/).filter(Boolean).map(Number);
    if (denominations.some((d) => !Number.isFinite(d) || d <= 0)) {
      setBusy(false);
      return setError("Notes and coins must be numbers above zero, separated by commas.");
    }
    const res = await cashierApi("/api/hotel/cashier/settings", "PUT", {
      slug,
      defaultOpeningFloat: Number(s.defaultOpeningFloat) || 0,
      varianceTolerance: Number(s.varianceTolerance) || 0,
      denominations: [...new Set(denominations)].sort((a, b) => b - a),
      paymentMethods: s.paymentMethods,
      dropRequired: s.dropRequired,
      dropLimit: s.dropRequired && s.dropLimit ? Number(s.dropLimit) : null,
      receiptPrefix: s.receiptPrefix.trim().toUpperCase(),
      receiptFooter: s.receiptFooter,
      closeNeedsSecondApprover: s.closeNeedsSecondApprover,
    });
    setBusy(false);
    if (res.error) return setError(res.error);
    setSaved(true);
    router.refresh();
  }

  return (
    <HmsCard title="Cashier settings" icon={Settings} meaning="neutral" description={canEdit ? `Amounts are in ${currency}.` : "You can look at these, but only the head of the Cashier department, an admin or the owner can change them."}>
      <fieldset disabled={!canEdit} className="space-y-5">
        <HmsAlert message={error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <HmsField id="cs-float" label="Default opening float" hint="Offered when a cashier opens a shift and nobody left a float.">
            <input id="cs-float" inputMode="decimal" value={s.defaultOpeningFloat} onChange={(e) => setS({ ...s, defaultOpeningFloat: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} />
          </HmsField>
          <HmsField id="cs-tol" label="Variance tolerance" hint="A count off by more than this needs a reason and goes to a manager.">
            <input id="cs-tol" inputMode="decimal" value={s.varianceTolerance} onChange={(e) => setS({ ...s, varianceTolerance: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} />
          </HmsField>
        </div>
        <HmsField id="cs-den" label="Notes and coins" hint="The values counted when a shift closes, separated by commas.">
          <input id="cs-den" value={s.denominations} onChange={(e) => setS({ ...s, denominations: e.target.value })} className={hmsInput} />
        </HmsField>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-800">Ways a guest can pay at the cashier</legend>
          <div className="flex flex-wrap gap-4">
            {METHODS.map((m) => (
              <label key={m.key} className="flex items-center gap-2 text-sm text-slate-800">
                <input type="checkbox" checked={s.paymentMethods[m.key]} onChange={(e) => setS({ ...s, paymentMethods: { ...s.paymentMethods, [m.key]: e.target.checked } })} />
                {m.label}
              </label>
            ))}
          </div>
          <p className="text-xs text-slate-600">The HMS records payments. It never takes them; cards and transfers are entered after they happen.</p>
        </fieldset>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-slate-800"><input type="checkbox" checked={s.dropRequired} onChange={(e) => setS({ ...s, dropRequired: e.target.checked })} /> Ask cashiers to drop cash to the safe when the drawer is full</label>
          {s.dropRequired ? (
            <HmsField id="cs-drop" label="Drop when the drawer holds more than">
              <input id="cs-drop" inputMode="decimal" value={s.dropLimit} onChange={(e) => setS({ ...s, dropLimit: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} />
            </HmsField>
          ) : null}
        </div>
        <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
          <HmsField id="cs-prefix" label="Receipt prefix" hint="Up to 8 letters.">
            <input id="cs-prefix" value={s.receiptPrefix} maxLength={8} onChange={(e) => setS({ ...s, receiptPrefix: e.target.value.replace(/[^A-Za-z0-9]/g, "") })} className={hmsInput} />
          </HmsField>
          <HmsField id="cs-footer" label="Receipt footer">
            <input id="cs-footer" value={s.receiptFooter} maxLength={300} onChange={(e) => setS({ ...s, receiptFooter: e.target.value })} className={hmsInput} />
          </HmsField>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-800"><input type="checkbox" checked={s.closeNeedsSecondApprover} onChange={(e) => setS({ ...s, closeNeedsSecondApprover: e.target.checked })} /> A second person (a manager&apos;s PIN) must approve when a shift closes</label>
        {canEdit ? (
          <div className="flex items-center gap-3">
            <button type="button" className={hmsButton.primary} disabled={busy || !s.receiptPrefix} onClick={save}>Save settings</button>
            {saved ? <span role="status" className="text-sm text-emerald-700">Saved.</span> : null}
          </div>
        ) : null}
      </fieldset>
    </HmsCard>
  );
}
