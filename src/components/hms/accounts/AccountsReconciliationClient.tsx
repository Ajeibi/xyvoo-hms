"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CreditCard, ListChecks, Scale } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import type { ReconciliationView } from "@/lib/hms/payment-reconciliation";
import { CONFIRM_METHOD_LABEL, CONFIRM_PLACE_LABEL, basePlace } from "@/lib/hms/payment-confirmation-shared";
import { RECON_STATUS_LABEL, type ReconStatus } from "@/lib/hms/payment-reconciliation-shared";
import { AccountsSubNav } from "@/components/hms/accounts/AccountsSubNav";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";

/*
 * Payment reconciliation (CP-13): every "confirm later" payment, matched against cash-ups (cash), the card
 * machine's settlement for the day (POS) or an imported bank statement (transfers). Matched ones are confirmed
 * together; a mismatch shows the difference so accounting can look into it from the inbox.
 */

type View = ReconciliationView & { canConfirm: boolean };

const money = (n: number) => `₦${n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;

const STATUS_STYLE: Record<ReconStatus, string> = {
  matched: "border-emerald-200 bg-emerald-50 text-emerald-900",
  mismatch: "border-red-200 bg-red-50 text-red-900",
  unmatched: "border-slate-200 bg-slate-50 text-slate-700",
};
const FILTERS: (ReconStatus | "all")[] = ["all", "matched", "mismatch", "unmatched"];

export function AccountsReconciliationClient({ slug, canAccessAllDepartments }: { slug: string; canAccessAllDepartments: boolean }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ReconStatus | "all">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [settle, setSettle] = useState<{ date: string; posTerminalId: string; total: string; notes: string }>({ date: "", posTerminalId: "", total: "", notes: "" });

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ slug });
      if (from) qs.set("from", from);
      if (to) qs.set("to", to);
      const res = await fetch(`/api/hotel/payment-reconciliation?${qs}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Could not load the reconciliation.");
        return;
      }
      setError(null);
      const view = json as View;
      setData(view);
      if (!from) setFrom(view.from);
      if (!to) setTo(view.to);
      setPicked((p) => new Set([...p].filter((id) => view.rows.some((r) => r.id === id && r.result.status === "matched"))));
    } catch {
      setError("Could not reach the server.");
    }
  }, [slug, from, to]);

  useEffect(() => {
    // On open and when the dates change; Refresh reloads by hand.
    void load();
  }, [load]);

  const rows = useMemo(() => (data?.rows ?? []).filter((r) => filter === "all" || r.result.status === filter), [data, filter]);
  const matchedIds = useMemo(() => (data?.rows ?? []).filter((r) => r.result.status === "matched").map((r) => r.id), [data]);
  const canConfirm = data?.canConfirm ?? false;

  function toggle(id: string) {
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/hotel/payment-reconciliation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, ...body }),
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, json };
  }

  async function confirmPicked() {
    if (!picked.size) return;
    setBusy(true);
    try {
      const { ok, json } = await post({ action: "confirm", ids: [...picked], from: data?.from, to: data?.to });
      if (!ok) {
        toastError(json.error ?? "Could not confirm.");
        return;
      }
      const skipped = (json.skipped ?? []) as { reason: string }[];
      toastSuccess(`${json.confirmed} payment${json.confirmed === 1 ? "" : "s"} confirmed${skipped.length ? `; ${skipped.length} skipped (no longer matched)` : ""}.`);
      setPicked(new Set());
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function saveSettlement(e: React.FormEvent) {
    e.preventDefault();
    const total = Number(settle.total);
    if (!settle.date || !Number.isFinite(total) || total < 0) {
      toastError("Pick the day and enter the settled total.");
      return;
    }
    setBusy(true);
    try {
      const { ok, json } = await post({
        action: "settlement",
        businessDate: settle.date,
        posTerminalId: settle.posTerminalId || null,
        total,
        notes: settle.notes || undefined,
      });
      if (!ok) {
        toastError(json.error ?? "Could not save the settlement.");
        return;
      }
      toastSuccess("Settlement saved.");
      setSettle({ date: "", posTerminalId: "", total: "", notes: "" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  const s = data?.summary;

  return (
    <HmsPage wide>
      <HmsPageHeader
        eyebrow="Accounts"
        meaning="money"
        title="Payment reconciliation"
        description="Payments set to “confirm later”, matched against cash-ups, card machine settlements and the bank statement. Confirm the matched ones together; look into the ones that don’t match."
      />
      <AccountsSubNav slug={slug} canAccessAllDepartments={canAccessAllDepartments} />

      {data && !data.ready ? (
        <HmsWarning title="Not set up yet">The database update for payment confirmation hasn&apos;t been run, so there is nothing to show.</HmsWarning>
      ) : null}
      {error ? <HmsWarning>{error}</HmsWarning> : null}
      {data && !canConfirm ? <HmsWarning>You can see this screen, but only the people the hotel chose in Settings can confirm payments or enter settlements.</HmsWarning> : null}

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium text-slate-800">
          From
          <input type="date" className={`${hmsInput} mt-1 block`} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-sm font-medium text-slate-800">
          To
          <input type="date" className={`${hmsInput} mt-1 block`} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" className={hmsButton.secondary} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {s ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {(["matched", "mismatch", "unmatched"] as ReconStatus[]).map((k) => (
            <div key={k} className={`rounded-xl border px-4 py-3 ${STATUS_STYLE[k]}`}>
              <p className="text-sm font-medium">{RECON_STATUS_LABEL[k]}</p>
              <p className="text-2xl font-semibold tabular-nums">{s[k].count}</p>
              <p className="text-sm tabular-nums">{money(s[k].amount)}</p>
            </div>
          ))}
        </div>
      ) : null}

      <HmsCard id="recon-list" title="Payments waiting" icon={ListChecks} meaning="money" flush>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div role="tablist" aria-label="Show" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button
                key={f}
                role="tab"
                aria-selected={f === filter}
                onClick={() => setFilter(f)}
                className={`rounded-full border px-3.5 py-1 text-sm font-medium ${f === filter ? "border-xyvoo-blue-deep bg-xyvoo-blue-deep text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}`}
              >
                {f === "all" ? "All" : RECON_STATUS_LABEL[f]}
              </button>
            ))}
          </div>
          {canConfirm ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={hmsButton.secondary} disabled={!matchedIds.length || busy} onClick={() => setPicked(new Set(matchedIds))}>
                Pick all matched ({matchedIds.length})
              </button>
              <button type="button" className={hmsButton.primary} disabled={!picked.size || busy} onClick={() => void confirmPicked()}>
                {busy ? "Saving…" : picked.size ? `Confirm ${picked.size} matched` : "Confirm matched"}
              </button>
            </div>
          ) : null}
        </div>
        {!data ? (
          <p className="px-5 py-6 text-sm text-slate-600">Loading…</p>
        ) : rows.length === 0 ? (
          <HmsEmptyState bare art="page" meaning="money" title="Nothing here" description="Payments set to “confirm later” show up here for the dates picked." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-slate-700">
                <tr>
                  <th className="px-4 py-2 font-medium">
                    <span className="sr-only">Pick</span>
                  </th>
                  <th className="px-4 py-2 font-medium">Day</th>
                  <th className="px-4 py-2 font-medium">Payment</th>
                  <th className="px-4 py-2 font-medium">Where / who</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                  <th className="px-4 py-2 font-medium">Match</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="px-4 py-3">
                      {canConfirm && r.result.status === "matched" ? (
                        <input type="checkbox" aria-label={`Pick ${money(r.amount)} ${CONFIRM_METHOD_LABEL[r.method]}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums">{r.date}</td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{CONFIRM_METHOD_LABEL[r.method]}</p>
                      {r.posTerminalName ? <p className="text-slate-600">{r.posTerminalName}</p> : null}
                      {r.reference ? <p className="text-slate-600">Ref {r.reference}</p> : null}
                      {r.state === "pending_fallback" ? <p className="text-orange-800">Went ahead without confirmation</p> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      <p>{CONFIRM_PLACE_LABEL[basePlace(r.place)] ?? r.place}</p>
                      <p>{[r.guestName, r.roomCode ? `Room ${r.roomCode}` : null].filter(Boolean).join(" · ")}</p>
                      {r.askedByName ? <p className="text-slate-600">Taken by {r.askedByName}</p> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium tabular-nums">{money(r.amount)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[r.result.status]}`}>{RECON_STATUS_LABEL[r.result.status]}</span>
                      {r.result.status === "mismatch" && r.result.difference !== null ? (
                        <span className="ml-2 font-medium tabular-nums text-red-800">{signed(r.result.difference)}</span>
                      ) : null}
                      <p className="mt-1 text-slate-600">{r.result.note}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>

      <HmsCard id="pos-settlements" title="Card machine settlements" icon={CreditCard} meaning="money">
        <p className="text-sm text-slate-700">
          Enter what each machine settled to the bank for a day. It is checked against the card payments the confirmation log holds for that machine and day. Card
          payments at places set to “no confirmation” aren’t in the log, so they aren’t counted.
        </p>
        {data?.missingSettlements.length ? (
          <div className="mt-3">
            <p className="text-sm font-medium text-slate-900">Waiting for a settlement</p>
            <ul className="mt-1 flex flex-wrap gap-2">
              {data.missingSettlements.map((m) => (
                <li key={`${m.date}|${m.posTerminalId ?? ""}`}>
                  <button
                    type="button"
                    className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-sm text-amber-900 hover:bg-amber-100"
                    onClick={() => setSettle({ date: m.date, posTerminalId: m.posTerminalId ?? "", total: "", notes: "" })}
                  >
                    {m.date} · {m.posTerminalName} · recorded {money(m.recorded)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {canConfirm ? (
          <form onSubmit={saveSettlement} className="mt-4 grid gap-3 sm:grid-cols-[auto_1fr_auto_1fr_auto] sm:items-end">
            <label className="text-sm font-medium text-slate-800">
              Day
              <input type="date" required className={`${hmsInput} mt-1 block`} value={settle.date} onChange={(e) => setSettle({ ...settle, date: e.target.value })} />
            </label>
            <label className="text-sm font-medium text-slate-800">
              Machine
              <select className={`${hmsInput} mt-1 block w-full`} value={settle.posTerminalId} onChange={(e) => setSettle({ ...settle, posTerminalId: e.target.value })}>
                <option value="">No machine named</option>
                {(data?.terminals ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm font-medium text-slate-800">
              Settled total (₦)
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                required
                className={`${hmsInput} mt-1 block`}
                value={settle.total}
                onChange={(e) => setSettle({ ...settle, total: e.target.value })}
              />
            </label>
            <label className="text-sm font-medium text-slate-800">
              Note (optional)
              <input className={`${hmsInput} mt-1 block w-full`} maxLength={300} value={settle.notes} onChange={(e) => setSettle({ ...settle, notes: e.target.value })} />
            </label>
            <button type="submit" className={hmsButton.primary} disabled={busy}>
              Save
            </button>
          </form>
        ) : null}
        {data?.settlements.length ? (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-slate-700">
                <tr>
                  <th className="px-4 py-2 font-medium">Day</th>
                  <th className="px-4 py-2 font-medium">Machine</th>
                  <th className="px-4 py-2 text-right font-medium">Settled</th>
                  <th className="px-4 py-2 text-right font-medium">Recorded</th>
                  <th className="px-4 py-2 text-right font-medium">Difference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {data.settlements.map((st) => {
                  const diff = Math.round((st.total - st.recorded) * 100) / 100;
                  return (
                    <tr key={st.id}>
                      <td className="px-4 py-2 tabular-nums">{st.date}</td>
                      <td className="px-4 py-2">{st.posTerminalName}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(st.total)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(st.recorded)}</td>
                      <td className={`px-4 py-2 text-right font-medium tabular-nums ${Math.abs(diff) < 0.01 ? "text-emerald-800" : "text-red-800"}`}>
                        {Math.abs(diff) < 0.01 ? "Balanced" : signed(diff)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </HmsCard>

      <HmsCard id="recon-sources" title="Where the matches come from" icon={Scale} meaning="money">
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>Cash: the cash-up of the person who took it, for that day. A cash-up that balanced matches; one that is over or short shows by how much.</li>
          <li>Card machine: the settlement entered above for that machine and day.</li>
          <li>
            Bank transfer: a line of the same amount on a bank statement imported in Bank reconciliation, within a few days (the reference helps pick the right one).
            {data ? ` ${data.bankLinesLoaded} statement line${data.bankLinesLoaded === 1 ? "" : "s"} in range.` : ""}
          </li>
        </ul>
      </HmsCard>
    </HmsPage>
  );
}
