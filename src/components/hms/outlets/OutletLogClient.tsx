"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { NotebookPen } from "lucide-react";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { canEditLogEntry, groupLogByDay, type DailyLogEntry } from "@/lib/hms/outlet-report-rules";

/*
 * The daily log of a point of sale (outlets plan, Phase 10): write what happened today (notes, incidents, a
 * handover to the next shift) and read back earlier days. The server has the final say on who may change what.
 */

type Text = { notes: string; incidents: string; handover: string };
const blank: Text = { notes: "", incidents: "", handover: "" };
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

const FIELDS: { key: keyof Text; label: string; hint: string }[] = [
  { key: "notes", label: "What happened", hint: "Busy times, what sold well, anything worth knowing" },
  { key: "incidents", label: "Incidents", hint: "Breakages, complaints, theft, a till or scanner problem" },
  { key: "handover", label: "Handover", hint: "What the next shift needs to know or do" },
];

function EntryForm({ initial, busy, onSave, onCancel, dateInput }: { initial: Text; busy: boolean; onSave: (t: Text) => void; onCancel?: () => void; dateInput?: React.ReactNode }) {
  const [text, setText] = useState<Text>(initial);
  const empty = !text.notes.trim() && !text.incidents.trim() && !text.handover.trim();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty) onSave(text);
      }}
    >
      {dateInput}
      {FIELDS.map((f) => (
        <div key={f.key}>
          <label htmlFor={`log-${f.key}-${initial === blank ? "new" : "edit"}`} className="mb-1 block text-sm font-medium text-slate-800">
            {f.label} <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <textarea
            id={`log-${f.key}-${initial === blank ? "new" : "edit"}`}
            rows={f.key === "notes" ? 3 : 2}
            maxLength={4000}
            placeholder={f.hint}
            value={text[f.key]}
            onChange={(e) => setText((t) => ({ ...t, [f.key]: e.target.value }))}
            className={hmsInput}
          />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={hmsButton.primary} disabled={busy || empty}>
          {busy ? "Saving…" : "Save entry"}
        </button>
        {onCancel ? (
          <button type="button" className={hmsButton.secondary} onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function OutletLogClient({
  slug,
  outletId,
  userId,
  canManage,
  today,
  initial,
}: {
  slug: string;
  outletId: string;
  userId: string | null;
  canManage: boolean;
  today: string;
  initial: DailyLogEntry[];
}) {
  const router = useRouter();
  const [entries, setEntries] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [formKey, setFormKey] = useState(0);

  async function send(action: "add" | "update" | "delete", entry: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/hotel/outlets/${outletId}/log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, action, entry }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; entry?: DailyLogEntry };
      if (!res.ok) {
        setError(json.error ?? "That didn't save. Try again.");
        return false;
      }
      if (action === "delete") setEntries((list) => list.filter((e) => e.id !== entry.id));
      else if (json.entry) setEntries((list) => [...list.filter((e) => e.id !== json.entry!.id), json.entry!]);
      router.refresh();
      return true;
    } catch {
      setError("You seem to be offline. The log saves only while connected.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const days = groupLogByDay(entries);

  return (
    <div className="space-y-6">
      <HmsAlert message={error} />
      <HmsCard title="Write in the log" description={`For ${day(date)}`} icon={NotebookPen} meaning="neutral">
        <EntryForm
          key={formKey}
          initial={blank}
          busy={busy}
          dateInput={
            canManage ? (
              <div className="max-w-xs">
                <label htmlFor="log-date" className="mb-1 block text-sm font-medium text-slate-800">
                  Business day
                </label>
                <input id="log-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} className={hmsInput} />
              </div>
            ) : null
          }
          onSave={async (t) => {
            if (await send("add", { ...t, businessDate: date })) setFormKey((k) => k + 1);
          }}
        />
      </HmsCard>

      {days.length === 0 ? (
        <HmsEmptyState icon={NotebookPen} meaning="neutral" title="Nothing in the log yet" description="Entries for this period show here, newest day first." />
      ) : (
        days.map((d) => (
          <HmsCard key={d.date} title={day(d.date)} description={`${d.entries.length} entr${d.entries.length === 1 ? "y" : "ies"}`} meaning="neutral">
            <ul className="divide-y divide-slate-100">
              {d.entries.map((e) => {
                const mine = canEditLogEntry(e, { userId, manages: canManage }, today);
                if (editing === e.id) {
                  return (
                    <li key={e.id} className="py-3">
                      <EntryForm
                        initial={{ notes: e.notes ?? "", incidents: e.incidents ?? "", handover: e.handover ?? "" }}
                        busy={busy}
                        onCancel={() => setEditing(null)}
                        onSave={async (t) => {
                          if (await send("update", { ...t, id: e.id })) setEditing(null);
                        }}
                      />
                    </li>
                  );
                }
                return (
                  <li key={e.id} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm text-slate-600">
                        <span className="font-medium text-slate-900">{e.authorName ?? "Staff"}</span> at {time(e.createdAt)}
                        {e.updatedAt.slice(0, 16) !== e.createdAt.slice(0, 16) ? ` · changed ${time(e.updatedAt)}` : ""}
                      </p>
                      {mine ? (
                        <div className="flex gap-1">
                          <button type="button" className={hmsButton.quiet} onClick={() => setEditing(e.id)} disabled={busy}>
                            Change
                          </button>
                          {canManage ? (
                            <button
                              type="button"
                              className={hmsButton.danger}
                              disabled={busy}
                              onClick={() => {
                                if (window.confirm("Remove this entry from the log? This can't be undone.")) void send("delete", { id: e.id });
                              }}
                            >
                              Remove
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    {e.notes ? <p className="whitespace-pre-wrap text-sm text-slate-800">{e.notes}</p> : null}
                    {e.incidents ? (
                      <div className="text-sm">
                        <HmsPill tone="red">Incident</HmsPill>
                        <p className="mt-1 whitespace-pre-wrap text-slate-800">{e.incidents}</p>
                      </div>
                    ) : null}
                    {e.handover ? (
                      <div className="text-sm">
                        <HmsPill tone="blue">Handover</HmsPill>
                        <p className="mt-1 whitespace-pre-wrap text-slate-800">{e.handover}</p>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </HmsCard>
        ))
      )}
    </div>
  );
}
