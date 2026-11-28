"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  DEFAULT_ABSORBABLE_DEPARTMENTS,
  HOUSEKEEPING_INSPECTOR,
  MERGEABLE_DEPARTMENTS,
  MERGE_PRESETS,
  describeMergeEffect,
  mergeWarnings,
  normalizeMerges,
  type DepartmentMerge,
} from "@/lib/hms/department-merges";
import { departmentLabel, outletKey, type OutletInfo } from "@/lib/hms/outlet-keys";

type LoginRow = { userId: string; fullName: string; departmentRole: string; staffLevel: "hod" | "staff" };

/**
 * Department merge: one row per department with an "Also handles…" choice. Presets fill it in; the admin can
 * change anything after. Warnings show live and never block. Saving changes access at once and deletes nothing.
 */
export function DepartmentMergeSetup({
  slug,
  initialMerges,
  available,
  logins,
  outlets = [],
}: {
  slug: string;
  initialMerges: DepartmentMerge[];
  available: boolean;
  logins: LoginRow[];
  /** The hotel's points of sale; each can handle or be handled like a department. */
  outlets?: OutletInfo[];
}) {
  const [merges, setMerges] = useState<DepartmentMerge[]>(() => normalizeMerges(initialMerges));
  const [saved, setSaved] = useState<DepartmentMerge[]>(() => normalizeMerges(initialMerges));
  // Logins in a department that is now handled by another: keep (default) or move under the host.
  const [moves, setMoves] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  // The inspector is offered only once the admin chooses to show it.
  const [showInspector, setShowInspector] = useState(() => merges.some((m) => m.absorbed === HOUSEKEEPING_INSPECTOR));

  const outletKeys = outlets.map((o) => outletKey(o.id));
  const label = (department: string) => departmentLabel(department, outlets);
  const absorbable = [...(showInspector ? MERGEABLE_DEPARTMENTS : DEFAULT_ABSORBABLE_DEPARTMENTS), ...outletKeys];
  const warnings = useMemo(() => mergeWarnings(merges, outlets), [merges, outlets]);
  const dirty = JSON.stringify(normalizeMerges(merges).map((m) => `${m.host}|${m.absorbed}`).sort()) !== JSON.stringify(saved.map((m) => `${m.host}|${m.absorbed}`).sort());

  const hostOf = (department: string) => merges.find((m) => m.absorbed === department)?.host ?? null;
  const toggle = (host: string, absorbed: string) =>
    setMerges((current) =>
      current.some((m) => m.host === host && m.absorbed === absorbed)
        ? current.filter((m) => !(m.host === host && m.absorbed === absorbed))
        : [...current, { host, absorbed }],
    );

  const affectedLogins = logins.filter((l) => hostOf(l.departmentRole));

  async function save() {
    setSaving(true);
    try {
      const body = {
        slug,
        merges,
        moves: affectedLogins.filter((l) => moves[l.userId]).map((l) => ({ userId: l.userId, toDepartment: hostOf(l.departmentRole)! })),
      };
      const res = await fetch("/api/hotel/staff/department-merges", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Could not save", data.error ?? "Try again.");
        return;
      }
      setSaved(normalizeMerges(data.merges ?? merges));
      setMoves({});
      toastSuccess("Departments saved", "The change applies at once to everyone it touches.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {!available ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Department merging isn&apos;t switched on for this hotel yet because the database update hasn&apos;t been run. Until then every department stands on its own.
        </p>
      ) : null}

      <HmsCard title="Start from a preset" description="Pick the closest one, then change anything below.">
        <div className="flex flex-wrap gap-3">
          {MERGE_PRESETS.map((p) => (
            <button key={p.key} type="button" className={`${hmsButton.secondary} max-w-md flex-col items-start text-left`} onClick={() => setMerges(normalizeMerges(p.merges))}>
              <span className="font-semibold">{p.label}</span>
              <span className="text-xs font-normal text-slate-600">{p.description}</span>
            </button>
          ))}
        </div>
      </HmsCard>

      {warnings.length > 0 ? (
        <div role="status" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {warnings.map((w, i) => (
            <p key={i} className="flex gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span>{w.message}</span>
            </p>
          ))}
        </div>
      ) : null}

      <HmsCard title="Who also handles what" description="Tick the departments each one also handles. Handling is not chained: if A handles B and B handles C, A does not get C unless you tick it too.">
        <div className="divide-y divide-slate-100">
          {[...MERGEABLE_DEPARTMENTS.filter((d) => d !== HOUSEKEEPING_INSPECTOR || showInspector || merges.some((m) => m.host === d)), ...outletKeys].map((host) => {
            const effect = describeMergeEffect(host, merges, outlets);
            const handledBy = hostOf(host);
            return (
              <div key={host} className="py-3">
                <p className="text-sm font-semibold text-slate-900">
                  {label(host)}
                  {handledBy ? <span className="ml-2 text-xs font-normal text-slate-500">(also handled by {label(handledBy)})</span> : null}
                </p>
                <p className="mb-2 text-xs text-slate-500">Also handles…</p>
                <div className="flex flex-wrap gap-2">
                  {absorbable
                    .filter((d) => d !== host)
                    .map((d) => {
                      const on = merges.some((m) => m.host === host && m.absorbed === d);
                      return (
                        <label key={d} className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm ${on ? "border-blue-300 bg-blue-50 text-blue-900" : "border-slate-200 bg-white text-slate-700"}`}>
                          <input type="checkbox" checked={on} onChange={() => toggle(host, d)} />
                          {label(d)}
                        </label>
                      );
                    })}
                </div>
                {effect ? <p className="mt-2 text-sm text-slate-700">{effect}</p> : null}
              </div>
            );
          })}
        </div>
        {!showInspector ? (
          <button type="button" className={`${hmsButton.quiet} mt-3`} onClick={() => setShowInspector(true)}>
            Show Housekeeping Inspector as well (not recommended: the same person could clean and pass a room)
          </button>
        ) : null}
      </HmsCard>

      {affectedLogins.length > 0 ? (
        <HmsCard title="Logins already in a handled department" description="Their own login keeps working either way. Tick a person to move them under the department that handles theirs.">
          <ul className="divide-y divide-slate-100 text-sm">
            {affectedLogins.map((l) => (
              <li key={l.userId} className="flex items-center justify-between gap-3 py-2">
                <span>
                  {l.fullName} <span className="text-slate-500">· {label(l.departmentRole)} · {l.staffLevel === "hod" ? "HOD" : "Staff"}</span>
                </span>
                <label className="inline-flex items-center gap-2 text-slate-700">
                  <input type="checkbox" checked={Boolean(moves[l.userId])} onChange={(e) => setMoves((m) => ({ ...m, [l.userId]: e.target.checked }))} />
                  Move to {label(hostOf(l.departmentRole) ?? "")}
                </label>
              </li>
            ))}
          </ul>
        </HmsCard>
      ) : null}

      <div className="flex items-center gap-3">
        <button type="button" className={hmsButton.primary} onClick={save} disabled={saving || !available}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          Save departments
        </button>
        <span className="text-sm text-slate-500">{dirty ? "You have changes that aren't saved." : "Saved. Switching a merge off removes the extra access at once and deletes nothing."}</span>
      </div>
    </div>
  );
}
