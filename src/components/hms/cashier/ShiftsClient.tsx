"use client";

import { useState } from "react";
import Link from "next/link";
import { History } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { PinField, cashierApi, dateTime, fmt } from "@/components/hms/cashier/cashier-ui";
import type { Adjustment, ShiftRow } from "@/lib/hms/cashier/shifts";
import { useFreshFigures } from "@/components/hms/shifts/use-fresh-figures";

/** Shift history. A closed shift is locked: managers review flagged ones, and a correction is a logged adjustment, never an edit. */
export function ShiftsClient({ slug, currency, shifts, adjustments, canReview, userId, canCloseOthers }: { slug: string; currency: string; shifts: ShiftRow[]; adjustments: Adjustment[]; canReview: boolean; userId: string; canCloseOthers: boolean }) {
  const { updating, refresh } = useFreshFigures();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adjust, setAdjust] = useState<ShiftRow | null>(null);
  const [adj, setAdj] = useState({ amount: "", reason: "", pin: "" });
  const [needsPin, setNeedsPin] = useState(false);
  const [closing, setClosing] = useState<ShiftRow | null>(null);
  const [cl, setCl] = useState({ counted: "", reason: "", pin: "" });

  async function review(shiftId: string) {
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/shift", "POST", { slug, action: "review", shiftId });
    setBusy(false);
    if (res.error) return setError(res.error);
    refresh();
  }

  async function saveAdjustment() {
    if (!adjust) return;
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/shift", "POST", { slug, action: "adjust", shiftId: adjust.id, amount: Number(adj.amount), reason: adj.reason, approvalPin: adj.pin || undefined });
    setBusy(false);
    if (res.requiresPin) setNeedsPin(true);
    if (res.error) return setError(res.error);
    setAdjust(null);
    setAdj({ amount: "", reason: "", pin: "" });
    setNeedsPin(false);
    refresh();
  }

  async function closeOther() {
    if (!closing) return;
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/shift", "POST", { slug, action: "close", shiftId: closing.id, denominations: {}, other: Number(cl.counted) || 0, varianceReason: cl.reason || undefined, approvalPin: cl.pin || undefined });
    setBusy(false);
    if (res.error) return setError(res.error);
    setClosing(null);
    setCl({ counted: "", reason: "", pin: "" });
    refresh();
  }

  return (
    <HmsCard title="Shifts" icon={History} meaning="team" description="Every shift, newest first. Closed shifts are locked.">
      {updating ? <p role="status" className="mb-3 text-sm font-medium text-slate-600">Updating the figures…</p> : null}
      <HmsAlert message={error} />
      {shifts.length === 0 ? (
        <HmsEmptyState bare icon={History} meaning="team" title="No shifts yet" description="Shifts appear here once a cashier opens one." />
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {shifts.map((s) => {
            const adjusts = adjustments.filter((a) => a.shift_id === s.id);
            return (
              <li key={s.id} className="space-y-1 px-3 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{s.opened_by_name ?? "Cashier"} · {dateTime(s.opened_at)}{s.closed_at ? ` to ${dateTime(s.closed_at)}` : ""}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {s.desk_drawer ? <HmsPill tone="slate">Desk drawer</HmsPill> : null}
                    {!s.closed_at ? <HmsPill tone="blue">Open</HmsPill> : <HmsPill tone="slate">Closed</HmsPill>}
                    {s.review_status === "flagged" ? <HmsPill tone="red">Needs review</HmsPill> : s.review_status === "reviewed" ? <HmsPill tone="green">Reviewed</HmsPill> : null}
                  </span>
                </div>
                <p className="text-slate-700">
                  Float {fmt(s.opening_balance, currency)}
                  {s.closed_at ? ` · expected ${fmt(s.expected_balance, currency)} · counted ${fmt(s.closing_balance, currency)} · variance ${fmt(s.variance, currency)}` : ""}
                </p>
                {s.variance_reason ? <p className="text-slate-600">Reason given: {s.variance_reason}</p> : null}
                {s.card_expected != null ? <p className="text-xs text-slate-600">Card {fmt(s.card_expected, currency)}{s.card_reported != null ? ` (slip ${fmt(s.card_reported, currency)})` : ""} · Transfer {fmt(s.transfer_expected, currency)}{s.transfer_reported != null ? ` (alerts ${fmt(s.transfer_reported, currency)})` : ""}</p> : null}
                {s.second_approver_name ? <p className="text-xs text-slate-600">Second approver: {s.second_approver_name}</p> : null}
                {s.reviewed_by_name ? <p className="text-xs text-slate-600">Reviewed by {s.reviewed_by_name}{s.reviewed_at ? `, ${dateTime(s.reviewed_at)}` : ""}</p> : null}
                {adjusts.map((a) => (
                  <p key={a.id} className="text-xs text-amber-800">Adjustment {fmt(a.amount, currency)}: {a.reason} ({a.created_by_name}{a.approved_by_name ? `, approved by ${a.approved_by_name}` : ""})</p>
                ))}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link href={`/hms/${slug}/shift-cash-up/${s.id}`} className={hmsButton.small}>Cash-up sheet</Link>
                  {canReview && s.review_status === "flagged" && s.opened_by !== userId ? <button type="button" className={hmsButton.small} disabled={busy || updating} onClick={() => review(s.id)}>Mark reviewed</button> : null}
                  {s.closed_at ? <button type="button" className={hmsButton.small} onClick={() => setAdjust(s)}>Record a correction</button> : canCloseOthers && s.opened_by !== userId ? <button type="button" className={hmsButton.small} onClick={() => setClosing(s)}>Close for them</button> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={Boolean(adjust)} onOpenChange={(o) => !o && setAdjust(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Correct a closed shift</DialogTitle>
            <DialogDescription>The shift stays as it was closed. Your correction is added beside it and logged with who approved it. Use a minus for cash found missing.</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          <input aria-label="Amount" inputMode="decimal" placeholder="Amount (minus for less cash)" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value.replace(/[^\d.-]/g, "") })} className={hmsInput} />
          <input aria-label="Reason" placeholder="Why is this needed?" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} className={hmsInput} maxLength={300} />
          {needsPin ? <PinField id="adj-pin" value={adj.pin} onChange={(v) => setAdj({ ...adj, pin: v })} /> : null}
          <button type="button" className={hmsButton.primary} disabled={busy || updating || !Number(adj.amount) || !adj.reason.trim()} onClick={saveAdjustment}>Save correction</button>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(closing)} onOpenChange={(o) => !o && setClosing(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Close {closing?.opened_by_name ?? "their"} shift</DialogTitle>
            <DialogDescription>Count the drawer and enter the total. This is logged against your name.</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          <input aria-label="Cash counted" inputMode="decimal" placeholder="Cash counted in the drawer" value={cl.counted} onChange={(e) => setCl({ ...cl, counted: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} />
          <input aria-label="Reason" placeholder="Reason, if the count is off" value={cl.reason} onChange={(e) => setCl({ ...cl, reason: e.target.value })} className={hmsInput} maxLength={300} />
          <PinField id="close-other-pin" value={cl.pin} onChange={(v) => setCl({ ...cl, pin: v })} label="Manager PIN (if you are not a head of department)" />
          <button type="button" className={hmsButton.primary} disabled={busy || updating || cl.counted === ""} onClick={closeOther}>Close shift</button>
        </DialogContent>
      </Dialog>
    </HmsCard>
  );
}
