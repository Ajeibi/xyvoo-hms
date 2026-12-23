"use client";

import { useState } from "react";
import Link from "next/link";
import { Banknote, Clock, Loader2 } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import { PAYMENT_METHODS, type ShiftSummary } from "@/lib/hms/outlet-till-rules";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

/** Close the open shift with a cash count; every shift with its takings by method and cash over or short. */
export function OutletShiftsClient({
  slug,
  outletId,
  paused,
  currency,
  initialShifts,
}: {
  slug: string;
  outletId: string;
  paused: boolean;
  currency: string;
  initialShifts: ShiftSummary[];
}) {
  const money = (n: number) => formatMoney(n, currency);
  const [shifts, setShifts] = useState(initialShifts);
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = shifts.find((s) => s.status === "open");
  const diff = open && counted.trim() !== "" ? Number(counted) - open.cashInDrawer : null;

  const close = async () => {
    if (!open) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/hotel/outlets/${outletId}/till`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, action: "close", shiftId: open.id, countedCash: counted, note: note.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      const s = data.shift as { overShort: number | null; expectedCash: number | null; countedCash: number | null; closedAt: string; closedByName: string | null };
      setShifts(shifts.map((x) => (x.id === open.id ? { ...x, ...s, status: "closed" } : x)));
      setCounted("");
      setNote("");
      window.dispatchEvent(new Event("hms-shift-changed"));
      toastSuccess("Shift closed", s.overShort ? `${s.overShort > 0 ? "Over" : "Short"} by ${money(Math.abs(s.overShort))}.` : "Cash matches.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {open ? (
        <HmsCard title="Close the open shift" description={`Opened ${when(open.openedAt)} by ${open.openedByName ?? "staff"}. Count the cash in the drawer and enter it.`} icon={Banknote} meaning="money">
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <Stat label="Sales" value={`${open.sales}${open.voided ? ` (${open.voided} voided)` : ""}`} />
              <Stat label="Taken" value={money(open.total)} />
              <Stat label="Opening float" value={money(open.openingFloat)} />
              <Stat label="Cash expected in drawer" value={money(open.cashInDrawer)} strong />
            </dl>
            <ByMethod shift={open} money={money} />
            {paused ? (
              <HmsAlert message="This point of sale is paused." />
            ) : (
              <div className="grid max-w-2xl gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                <HmsField id="shift-counted" label={`Cash counted (${currency})`}>
                  <input id="shift-counted" className={hmsInput} inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
                </HmsField>
                <HmsField id="shift-note" label="Note" optional>
                  <input id="shift-note" className={hmsInput} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example, why cash is short" />
                </HmsField>
                <button type="button" className={hmsButton.primary} disabled={busy || counted.trim() === ""} onClick={close}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Close shift
                </button>
              </div>
            )}
            {diff != null && Number.isFinite(diff) ? (
              <p className={`text-sm font-semibold ${diff === 0 ? "text-emerald-700" : "text-amber-800"}`}>
                {diff === 0 ? "Cash matches." : `${diff > 0 ? "Over" : "Short"} by ${money(Math.abs(diff))}.`}
              </p>
            ) : null}
            {error ? <HmsAlert message={error} /> : null}
          </div>
        </HmsCard>
      ) : (
        <HmsCard title="No shift open" icon={Banknote} meaning="money">
          <p className="text-sm text-slate-700">
            Open a shift from the{" "}
            <Link href={`/hms/${slug}/outlets/${outletId}/till`} className="font-medium text-blue-700 hover:underline">
              Till
            </Link>{" "}
            to start selling.
          </p>
        </HmsCard>
      )}

      <HmsCard title="Past shifts" icon={Clock}>
        {shifts.filter((s) => s.status === "closed").length === 0 ? (
          <p className="py-3 text-sm text-slate-600">No closed shifts yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Shift</th>
                  <th className="py-2 pr-3 text-right font-medium">Sales</th>
                  <th className="py-2 pr-3 text-right font-medium">Taken</th>
                  <th className="py-2 pr-3 text-right font-medium">Cash expected</th>
                  <th className="py-2 pr-3 text-right font-medium">Counted</th>
                  <th className="py-2 text-right font-medium">Over / short</th>
                </tr>
              </thead>
              <tbody>
                {shifts
                  .filter((s) => s.status === "closed")
                  .map((s) => (
                    <tr key={s.id} className="border-b border-slate-100">
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-900">{when(s.openedAt)}</span>
                        <span className="block text-xs text-slate-500">
                          {s.openedByName ?? "staff"} → closed {when(s.closedAt)} by {s.closedByName ?? "staff"}
                        </span>
                        {s.closeNote ? <span className="block text-xs text-slate-600">{s.closeNote}</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{s.sales}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(s.total)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(s.expectedCash ?? 0)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(s.countedCash ?? 0)}</td>
                      <td className="py-2 text-right">
                        {!s.overShort ? <HmsPill tone="green">Matches</HmsPill> : <HmsPill tone="amber">{`${s.overShort > 0 ? "Over" : "Short"} ${money(Math.abs(s.overShort))}`}</HmsPill>}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-lg font-semibold text-slate-900" : "font-medium text-slate-900"}`}>{value}</dd>
    </div>
  );
}

function ByMethod({ shift, money }: { shift: ShiftSummary; money: (n: number) => string }) {
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      {PAYMENT_METHODS.map((m) => (
        <span key={m.key} className="rounded-full border border-slate-200 px-3 py-1 text-slate-700">
          {m.label}: <strong className="tabular-nums text-slate-900">{money(shift.byMethod[m.key])}</strong>
        </span>
      ))}
    </div>
  );
}
