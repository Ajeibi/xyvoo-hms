"use client";

import { useCallback, useEffect, useState } from "react";
import { Scale } from "lucide-react";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { cashierApi, dateTime, fmt } from "@/components/hms/cashier/cashier-ui";
import type { CashupRow, CashupSummary } from "@/lib/hms/cashier/cashups";

type Payload = {
  date: string;
  businessDate: string;
  mine: CashupSummary;
  history: CashupRow[];
  hotel: { summaries: CashupSummary[]; submitted: CashupRow[] } | null;
  canReview: boolean;
  /** The caller's shift still open from an earlier day, if any. */
  openEarlier?: { day: string; at: string } | null;
};

const TONE = { submitted: "amber", accepted: "green", returned: "red" } as const;
const LABEL = { submitted: "Waiting for review", accepted: "Accepted", returned: "Returned" } as const;

function Figures({ s, currency }: { s: CashupSummary; currency: string }) {
  const row = (k: string, v: string) => (<div className="flex justify-between gap-3 py-0.5"><dt className="text-slate-600">{k}</dt><dd className="font-medium tabular-nums text-slate-900">{v}</dd></div>);
  return (
    <dl className="grid gap-x-8 text-sm sm:grid-cols-2">
      <div>
        {row("Shifts", String(s.shifts))}
        {row("Opening floats", fmt(s.opening, currency))}
        {row("Expected cash", fmt(s.cash.expected, currency))}
        {row("Counted cash", fmt(s.cash.counted, currency))}
        {row("Cash variance", fmt(s.cash.variance, currency))}
        {row("Paid in / out / drops", `${fmt(s.paidIn, currency)} / ${fmt(s.paidOut, currency)} / ${fmt(s.drops, currency)}`)}
      </div>
      <div>
        {row("Card machine", `${fmt(s.card.expected, currency)}${s.card.reported != null ? ` (slip ${fmt(s.card.reported, currency)})` : ""}`)}
        {row("Bank transfers", `${fmt(s.transfer.expected, currency)}${s.transfer.reported != null ? ` (alerts ${fmt(s.transfer.reported, currency)})` : ""}`)}
        {row("Receipts", `${s.receipts.count} · ${fmt(s.receipts.amount, currency)}`)}
        {row("Cancelled receipts", `${s.voids.count} · ${fmt(s.voids.amount, currency)}`)}
        {row("Refunds", `${s.refunds.count} · ${fmt(s.refunds.amount, currency)}`)}
        {row("Change given", fmt(s.changeGiven, currency))}
      </div>
    </dl>
  );
}

/** Daily cash-up. A cashier submits their day; a manager or Accounts accepts or returns it. Accepted cash-ups are locked and feed Accounts as a posted summary. */
export function ReconciliationClient({ slug, currency, userId, initialDate }: { slug: string; currency: string; userId: string; initialDate: string }) {
  const [date, setDate] = useState(initialDate);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await cashierApi<Payload>(`/api/hotel/cashier/cashups?slug=${encodeURIComponent(slug)}&date=${date}`, "GET");
    if (res.error || !res.data) return setError(res.error ?? "Couldn't load the cash-up.");
    setData(res.data);
  }, [slug, date]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await cashierApi<Payload>(`/api/hotel/cashier/cashups?slug=${encodeURIComponent(slug)}&date=${date}`, "GET");
      if (cancelled) return;
      if (res.error || !res.data) return setError(res.error ?? "Couldn't load the cash-up.");
      setError("");
      setData(res.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, date]);

  async function submit() {
    setBusy(true);
    setError("");
    setNotice("");
    const res = await cashierApi("/api/hotel/cashier/cashups", "POST", { slug, action: "submit", date, note: note.trim() || undefined });
    setBusy(false);
    if (res.error) return setError(res.error);
    setNote("");
    setNotice("Cash-up submitted. A manager will review it.");
    load();
  }

  async function review(id: string, action: "accept" | "return") {
    setBusy(true);
    setError("");
    setNotice("");
    const res = await cashierApi("/api/hotel/cashier/cashups", "POST", { slug, action, id, note: reviewNote[id]?.trim() || undefined });
    setBusy(false);
    if (res.error) return setError(res.error);
    setNotice(action === "accept" ? "Accepted. It is locked and posted to Accounts as a summary." : "Returned to the cashier.");
    load();
  }

  const mineToday = data?.history.find((h) => h.businessDate === date && h.cashierId === userId) ?? null;
  const canSubmit = data && data.mine.shifts > 0 && data.mine.openShifts === 0 && (!mineToday || mineToday.status === "returned");

  return (
    <div className="space-y-4">
      <HmsAlert message={error} />
      {notice ? <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{notice}</p> : null}
      <div className="flex items-center gap-2">
        <label htmlFor="cashup-date" className="text-sm font-medium text-slate-800">Day</label>
        <input id="cashup-date" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${hmsInput} max-w-48`} />
      </div>
      {!data ? (
        <div className="h-40 animate-pulse rounded-2xl bg-slate-100" aria-busy="true" />
      ) : (
        <>
          {data.openEarlier ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>You still have a shift open since {data.openEarlier.at}. It belongs to the cash-up for {data.openEarlier.day}. Close it, then submit that day.</span>
              <button type="button" className={hmsButton.small} onClick={() => setDate(data.openEarlier!.day)}>
                Show {data.openEarlier.day}
              </button>
            </div>
          ) : null}
          <HmsCard title="My cash-up" icon={Scale} meaning="stock" description={mineToday ? `${LABEL[mineToday.status]}${mineToday.reviewedByName ? ` by ${mineToday.reviewedByName}` : ""}` : "Not submitted yet."}>
            {data.mine.shifts === 0 ? (
              <HmsEmptyState bare icon={Scale} meaning="stock" title="No shift on this day" description="Open and close a shift first. A cash-up is made from your closed shifts." />
            ) : (
              <div className="space-y-3">
                <Figures s={data.mine} currency={currency} />
                {data.mine.openShifts > 0 ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">You still have an open shift. Close it before you submit.</p> : null}
                {mineToday?.status === "returned" && mineToday.note ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">Returned: {mineToday.note}</p> : null}
                {canSubmit ? (
                  <div className="space-y-2">
                    <input aria-label="Note for the reviewer" placeholder="Note for the reviewer (optional)" value={note} onChange={(e) => setNote(e.target.value)} className={hmsInput} maxLength={300} />
                    <button type="button" className={hmsButton.primary} disabled={busy} onClick={submit}>Submit cash-up</button>
                  </div>
                ) : null}
              </div>
            )}
          </HmsCard>

          {data.hotel ? (
            <HmsCard title="The hotel's day" icon={Scale} meaning="stock" description="Every cashier's figures for this day.">
              {data.hotel.summaries.length === 0 ? (
                <p className="text-sm text-slate-600">No cashier worked a shift on this day.</p>
              ) : (
                <div className="space-y-4">
                  {data.hotel.summaries.map((s) => {
                    const sub = data.hotel!.submitted.find((c) => c.cashierId === s.cashierId);
                    return (
                      <div key={s.cashierId} className="space-y-2 rounded-xl border border-slate-200 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-slate-900">{s.cashierName}</p>
                          {sub ? <HmsPill tone={TONE[sub.status]}>{LABEL[sub.status]}</HmsPill> : <HmsPill tone="slate">Not submitted</HmsPill>}
                        </div>
                        <Figures s={s} currency={currency} />
                        {s.varianceReasons.length ? <p className="text-xs text-slate-600">Reasons given: {s.varianceReasons.join("; ")}</p> : null}
                        {sub && sub.status === "submitted" && data.canReview ? (
                          sub.cashierId === userId ? (
                            <p className="text-xs text-slate-600">Someone else has to review your own cash-up.</p>
                          ) : (
                            <div className="space-y-2">
                              <input aria-label="Review note" placeholder="Note (needed to return it)" value={reviewNote[sub.id] ?? ""} onChange={(e) => setReviewNote({ ...reviewNote, [sub.id]: e.target.value })} className={hmsInput} maxLength={300} />
                              <div className="flex gap-2">
                                <button type="button" className={hmsButton.primary} disabled={busy} onClick={() => review(sub.id, "accept")}>Accept</button>
                                <button type="button" className={hmsButton.secondary} disabled={busy} onClick={() => review(sub.id, "return")}>Return</button>
                              </div>
                            </div>
                          )
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </HmsCard>
          ) : null}

          <HmsCard title="Past cash-ups" icon={Scale} meaning="stock">
            {data.history.length === 0 ? (
              <p className="text-sm text-slate-600">None yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
                {data.history.slice(0, 30).map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span>{h.businessDate}{data.hotel ? ` · ${h.cashierName}` : ""} · variance {fmt(h.variance, currency)} · submitted {dateTime(h.submittedAt)}</span>
                    <HmsPill tone={TONE[h.status]}>{LABEL[h.status]}</HmsPill>
                  </li>
                ))}
              </ul>
            )}
          </HmsCard>
        </>
      )}
    </div>
  );
}
