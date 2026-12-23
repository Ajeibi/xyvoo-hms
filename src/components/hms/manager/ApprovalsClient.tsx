"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { APPROVALS_CHANGED } from "@/components/hms/manager/ApprovalsChip";
import { HmsAlert, HmsCard, HmsEmptyState, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { LIMIT_KINDS, money, SPEND_LABEL, STATUS_LABEL, type DetailRow, type LimitKind, type SpendLimits, type SpendRequest } from "@/lib/hms/manager/rules";
import type { WaitingItem } from "@/lib/hms/manager/waiting";
import { toastSuccess } from "@/lib/app-toast";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function post(body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch("/api/hotel/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (res?.ok) return null;
  const data = (await res?.json().catch(() => null)) as { error?: string } | null;
  return data?.error ?? "Couldn't reach the hotel's system. Check the list before trying again.";
}

function Details({ rows }: { rows: DetailRow[] }) {
  if (!rows.length) return null;
  return (
    <dl className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
      {rows.map((r, i) => (
        <div key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-3 py-2">
          <dt className="text-slate-600">{r.label}</dt>
          <dd className="break-words font-medium tabular-nums text-slate-900">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function WaitingCard({ slug, item }: { slug: string; item: WaitingItem }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(item.error ? `Last try didn't go through: ${item.error}` : "");
  const noteId = `note-${item.id}`;

  async function decide(approve: boolean) {
    if (!approve && !note.trim()) {
      setError("Say why you are refusing it, so they know what to change.");
      document.getElementById(noteId)?.focus();
      return;
    }
    setBusy(true);
    setError("");
    const problem = await post({ slug, action: "decide", type: item.type, id: item.id, approve, note: note.trim() || undefined });
    if (problem) {
      setError(problem);
      setBusy(false);
    } else {
      // The buttons stay off until the refreshed list drops this card.
      toastSuccess(approve ? "Approved." : "Refused.");
      window.dispatchEvent(new Event(APPROVALS_CHANGED));
    }
    router.refresh();
  }

  return (
    <li className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5" data-testid="waiting-item">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <HmsPill tone="amber">{item.kind}</HmsPill>
          <h2 className="mt-2 break-words font-heading text-base font-semibold text-slate-900">{item.title}</h2>
          <p className="mt-0.5 text-sm text-slate-600">
            {item.by ? `${item.by}, ` : ""}
            <span suppressHydrationWarning>{when(item.at)}</span>
          </p>
        </div>
        <p className="text-xl font-semibold tabular-nums text-slate-900">{money(item.amount, item.currency)}</p>
      </div>
      <Details rows={item.detail} />
      {item.busy ? (
        <p className="mt-3 text-sm text-slate-600">Approved and being recorded. If this stays here, check the records before asking for it again.</p>
      ) : (
        <div className="mt-4 space-y-3">
          <HmsAlert message={error} />
          <HmsField id={noteId} label="Note to them" hint="Needed if you refuse.">
            <input id={noteId} className={hmsInput} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} aria-describedby={`${noteId}-hint`} />
          </HmsField>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={hmsButton.primary} disabled={busy} onClick={() => void decide(true)}>
              {busy ? "Saving…" : "Approve"}
            </button>
            <button type="button" className={hmsButton.secondary} disabled={busy} onClick={() => void decide(false)}>
              Refuse
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function WaitingList({ slug, items }: { slug: string; items: WaitingItem[] }) {
  if (!items.length) return <HmsEmptyState icon={ShieldCheck} title="Nothing is waiting for you" description="Spending that needs your approval shows here, and you get an alert for each one." />;
  return (
    <ul className="grid items-start gap-4 xl:grid-cols-2">
      {items.map((i) => (
        <WaitingCard key={`${i.type}-${i.id}`} slug={slug} item={i} />
      ))}
    </ul>
  );
}

const TONE = { pending: "amber", processing: "blue", approved: "green", rejected: "red", cancelled: "slate", failed: "red" } as const;

/** Spending already decided, or a person's own requests (with Withdraw while they wait). */
export function RequestList({ slug, items, mine = false }: { slug: string; items: SpendRequest[]; mine?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function withdraw(id: string) {
    setBusy(id);
    setError((await post({ slug, action: "withdraw", id })) ?? "");
    setBusy("");
    router.refresh();
  }
  return (
    <div className="space-y-3">
      <HmsAlert message={error} />
      <ul className="divide-y divide-slate-100">
        {items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p className="break-words font-medium text-slate-900">{r.title}</p>
              <p className="text-slate-600">
                {SPEND_LABEL[r.kind]}
                {mine ? "" : `, asked by ${r.requestedByName ?? "a member of staff"}`}, <span suppressHydrationWarning>{when(r.createdAt)}</span>
              </p>
              {r.decidedByName ? (
                <p className="text-slate-600">
                  {r.status === "failed" ? "Approved" : STATUS_LABEL[r.status]} by {r.decidedByName}
                  {r.decisionNote ? `: ${r.decisionNote}` : ""}
                </p>
              ) : null}
              {r.error ? <p className="text-red-700">{r.error}</p> : null}
            </div>
            <div className="flex items-center gap-3">
              <span className="font-semibold tabular-nums text-slate-900">{money(r.amount, r.currency)}</span>
              <HmsPill tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</HmsPill>
              {mine && r.status === "pending" ? (
                <button type="button" className={hmsButton.small} disabled={busy === r.id} onClick={() => void withdraw(r.id)}>
                  Withdraw
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "am" : "pm"}`;

export function LimitsForm({ slug, limits, reportHour }: { slug: string; limits: SpendLimits; reportHour: number }) {
  const router = useRouter();
  const [values, setValues] = useState(() => Object.fromEntries(LIMIT_KINDS.map((k) => [k, String(limits[k] ?? 0)])) as Record<LimitKind, string>);
  const [hour, setHour] = useState(String(reportHour));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const entries = LIMIT_KINDS.map((k) => [k, Number(values[k])] as const);
    const bad = entries.find(([, v]) => !Number.isFinite(v) || v < 0);
    if (bad) return setError(`${SPEND_LABEL[bad[0]]}: enter an amount of zero or more.`);
    setBusy(true);
    const problem = await post({ slug, action: "settings", limits: Object.fromEntries(entries), reportHour: Number(hour) });
    setBusy(false);
    setError(problem ?? "");
    if (!problem) toastSuccess("Saved.");
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void save(e)} noValidate className="space-y-6">
      <HmsCard title="What can go through without asking you" description="Spending up to this amount is recorded at once and counts in the department's report. Anything above it waits for you. Leave 0 to be asked every time.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LIMIT_KINDS.map((k) => (
            <HmsField key={k} id={`limit-${k}`} label={SPEND_LABEL[k]}>
              <input id={`limit-${k}`} type="number" min={0} step="any" inputMode="decimal" className={hmsInput} value={values[k]} disabled={busy} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} />
            </HmsField>
          ))}
        </div>
        <p className="mt-4 text-sm text-slate-600">Payroll and repeating payments always wait for you.</p>
      </HmsCard>
      <HmsCard title="Department reports" description="Heads of department send their report each day. Any not sent by this time go to you on their own, without a note.">
        <div className="max-w-xs">
          <HmsField id="report-hour" label="Send the rest at">
            <select id="report-hour" className={hmsInput} value={hour} disabled={busy} onChange={(e) => setHour(e.target.value)}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </HmsField>
        </div>
      </HmsCard>
      <HmsAlert message={error} />
      <button type="submit" className={hmsButton.primary} disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
