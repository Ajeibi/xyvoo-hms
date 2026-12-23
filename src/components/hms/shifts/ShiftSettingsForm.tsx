"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { SHIFT_DEPARTMENTS, SHIFT_MODES, type ShiftMode } from "@/lib/hms/shifts/departments";
import type { ShiftSettings } from "@/lib/hms/shifts/money-shift";

/** The admin's shift settings: each department's mode, the auto-close hours and the shared desk drawer. */
export function ShiftSettingsForm({ slug, initial }: { slug: string; initial: ShiftSettings }) {
  const router = useRouter();
  const [modes, setModes] = useState<Record<string, ShiftMode>>(initial.departmentModes);
  const [hours, setHours] = useState(String(initial.autoCloseHours));
  const [shared, setShared] = useState(initial.sharedDeskDrawer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    const h = Math.round(Number(hours));
    if (!(h >= 4 && h <= 48)) return setError("Auto-close hours must be between 4 and 48.");
    setBusy(true);
    setError(null);
    setSaved(false);
    const res = await fetch("/api/hotel/shifts/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, departmentModes: modes, autoCloseHours: h, sharedDeskDrawer: shared }),
    }).catch(() => null);
    setBusy(false);
    const data = await res?.json().catch(() => ({}));
    if (!res?.ok) return setError((data as { error?: string })?.error ?? "Couldn't save. Try again.");
    setSaved(true);
    router.refresh();
  }

  return (
    <HmsCard title="How shifts work" description="Owners and admins only. Applies to everyone in each department.">
      {error ? <HmsAlert message={error} /> : null}
      {saved ? <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Saved.</p> : null}
      <div className="space-y-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-3 font-medium">Department</th>
              <th className="py-2 font-medium">Shift</th>
            </tr>
          </thead>
          <tbody>
            {SHIFT_DEPARTMENTS.map((d) => (
              <tr key={d.key} className="border-t border-slate-100">
                <td className="py-2 pr-3">
                  <span className="font-medium text-slate-900">{d.label}</span>
                  <span className="block text-xs text-slate-500">{d.money ? "Holds a cash drawer, so always required" : "On duty and handover note"}</span>
                </td>
                <td className="py-2">
                  <select
                    aria-label={`${d.label} shift`}
                    value={modes[d.key]}
                    disabled={d.money || busy}
                    onChange={(e) => setModes((m) => ({ ...m, [d.key]: e.target.value as ShiftMode }))}
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
                  >
                    {SHIFT_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="space-y-1 text-xs text-slate-600">
          {SHIFT_MODES.map((m) => (
            <li key={m.value}>
              <span className="font-medium text-slate-800">{m.label}:</span> {m.hint}
            </li>
          ))}
        </ul>
        <label className="block text-sm font-medium text-slate-800">
          Close forgotten shifts after
          <span className="mt-1 flex items-center gap-2">
            <input type="number" min={4} max={48} value={hours} onChange={(e) => setHours(e.target.value)} className="h-9 w-24 rounded-lg border border-slate-300 px-2 text-sm font-normal" />
            <span className="font-normal text-slate-600">hours</span>
          </span>
          <span className="mt-1 block text-xs font-normal text-slate-500">The night audit closes a duty shift left open this long and tells the head of department. For someone on the rota it is 4 hours after their rota shift ends. A shift holding a cash drawer is never closed for you: the drawer has to be counted.</span>
        </label>
        <label className="flex items-start gap-3 text-sm text-slate-800">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={shared} disabled={busy} onChange={(e) => setShared(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-900">Shared drawer at the desk</span>
            <span className="block text-slate-600">One drawer for the whole front desk; a shift change is a handover. Off, each receptionist counts their own drawer.</span>
          </span>
        </label>
        <button type="button" className={hmsButton.primary} disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </HmsCard>
  );
}
