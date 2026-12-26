"use client";

import { useState } from "react";
import { ClipboardCheck, Globe2, Lock } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  CHECKIN_FIELD_HELP,
  CHECKIN_FIELD_LABELS,
  CHECKIN_FIELDS,
  FIELD_MODE_LABELS,
  FIELD_MODES,
  LOCKED_FIELDS,
  NOT_HIDEABLE,
  type CheckInField,
  type CheckInRules,
  type FieldMode,
} from "@/lib/hms/checkin-rules-shared";
import { cn } from "@/lib/utils";

type Props = { slug: string; initial: CheckInRules; saved: boolean; updatedAt: string | null; tableReady: boolean; /** The hotel's time zone. */ timeZone: string };

const same = (a: CheckInRules, b: CheckInRules) =>
  CHECKIN_FIELDS.every((f) => a.fields[f] === b.fields[f]) &&
  a.foreignRequired.length === b.foreignRequired.length &&
  a.foreignRequired.every((f) => b.foreignRequired.includes(f));

/** The check-in form part of Settings > Check-in & payment rules (CP-3). */
export function CheckInRulesSettings({ slug, initial, saved, updatedAt, tableReady, timeZone }: Props) {
  const [base, setBase] = useState<CheckInRules>(initial);
  const [rules, setRules] = useState<CheckInRules>(initial);
  const [busy, setBusy] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(saved ? updatedAt : null);
  const dirty = !same(base, rules);

  const setMode = (f: CheckInField, m: FieldMode) => setRules((r) => ({ ...r, fields: { ...r.fields, [f]: m } }));
  const toggleForeign = (f: CheckInField, on: boolean) =>
    setRules((r) => ({ ...r, foreignRequired: CHECKIN_FIELDS.filter((x) => (x === f ? on : r.foreignRequired.includes(x))) }));

  async function save() {
    setBusy(true);
    try {
      const res = await fetch("/api/hotel/settings/checkin-rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, fields: rules.fields, foreignRequired: rules.foreignRequired }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Not saved", json.error ?? "Try again.");
        return;
      }
      const next = json.rules as CheckInRules;
      setBase(next);
      setRules(next);
      setLastSaved(new Date().toISOString());
      toastSuccess("Check-in rules saved");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {!tableReady ? (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          These rules can&apos;t be saved yet: the database update for them hasn&apos;t been run. Until then every check-in works as it does today.
        </p>
      ) : !lastSaved ? (
        <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          Your hotel hasn&apos;t set its own rules yet, so these are the rules it has always used. Change any of them and save.
        </p>
      ) : null}

      <HmsCard
        icon={ClipboardCheck}
        meaning="guests"
        title="Check-in form"
        description="For each detail, choose Required (check-in can't finish without it), Optional (asked, can be left empty) or Hidden (not asked at all)."
      >
        <div className="divide-y divide-slate-200">
          {CHECKIN_FIELDS.map((f) => {
            const labelId = `cr-${f}-label`;
            return (
              <div key={f} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p id={labelId} className="text-sm font-medium text-slate-900">
                    {CHECKIN_FIELD_LABELS[f]}
                  </p>
                  <p className="text-xs text-slate-600">{CHECKIN_FIELD_HELP[f]}</p>
                </div>
                <div role="radiogroup" aria-labelledby={labelId} className="inline-flex shrink-0 rounded-xl border border-slate-300 bg-white p-1">
                  {FIELD_MODES.map((m) => {
                    const disabled = m === "hidden" && NOT_HIDEABLE.includes(f);
                    const on = rules.fields[f] === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={disabled || busy}
                        title={disabled ? "This detail can't be hidden." : undefined}
                        onClick={() => setMode(f, m)}
                        className={cn(
                          "min-h-9 rounded-lg px-3 text-sm font-medium",
                          on ? "bg-blue-700 text-white" : "text-slate-700 hover:bg-slate-100",
                          disabled && "cursor-not-allowed opacity-40 hover:bg-transparent",
                        )}
                      >
                        {FIELD_MODE_LABELS[m]}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </HmsCard>

      <HmsCard
        icon={Globe2}
        meaning="guests"
        title="Guests from another country"
        description="Ticked details are required for a guest whose nationality isn't your hotel's country, even when they are optional or hidden for everyone else. A guest whose nationality isn't known yet counts as from another country."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {CHECKIN_FIELDS.filter((f) => f !== "nationality").map((f) => (
            <label key={f} className="flex items-center gap-3 text-sm text-slate-800">
              <input
                type="checkbox"
                className="h-5 w-5"
                disabled={busy}
                checked={rules.foreignRequired.includes(f)}
                onChange={(e) => toggleForeign(f, e.target.checked)}
              />
              <span>{CHECKIN_FIELD_LABELS[f]}</span>
            </label>
          ))}
        </div>
      </HmsCard>

      <HmsCard icon={Lock} meaning="guests" title="Always required" description="These can't be changed.">
        <ul className="space-y-2 text-sm">
          {LOCKED_FIELDS.map((l) => (
            <li key={l.label}>
              <span className="font-medium text-slate-900">{l.label}.</span> <span className="text-slate-600">{l.why}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-600">
          An ID photo is only asked for on online check-in; at the desk, staff see the ID itself. A check-in done on the offline desk with details missing still goes through, and shows in Needs attention once it syncs.
        </p>
      </HmsCard>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={hmsButton.primary} disabled={!dirty || busy || !tableReady} onClick={() => void save()}>
          {busy ? "Saving…" : "Save rules"}
        </button>
        <button type="button" className={hmsButton.secondary} disabled={!dirty || busy} onClick={() => setRules(base)}>
          Undo changes
        </button>
        {lastSaved ? <p className="text-xs text-slate-600">Last saved {new Date(lastSaved).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone })}</p> : null}
      </div>
    </div>
  );
}
