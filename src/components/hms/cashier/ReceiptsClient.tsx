"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Search } from "lucide-react";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsInput } from "@/components/hms/hms-ui";
import { cashierApi, dateTime, fmt, METHOD_LABEL } from "@/components/hms/cashier/cashier-ui";
import { ReceiptDialog } from "@/components/hms/cashier/ReceiptDialog";
import type { ReceiptRow } from "@/lib/hms/cashier/receipts";

/** The receipt register: search, filter, open, print, download and cancel. A cashier sees their own; the head of department and Accounts see everyone's. */
export function ReceiptsClient({ slug, currency, initial, seesAll }: { slug: string; currency: string; initial: ReceiptRow[]; seesAll: boolean }) {
  const [rows, setRows] = useState(initial);
  const [q, setQ] = useState("");
  const [method, setMethod] = useState("");
  const [status, setStatus] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<ReceiptRow | null>(null);
  const first = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const p = new URLSearchParams({ slug, status });
    if (q.trim()) p.set("q", q.trim());
    if (method) p.set("method", method);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    const res = await cashierApi<{ receipts: ReceiptRow[] }>(`/api/hotel/cashier/receipts?${p}`, "GET");
    setLoading(false);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't load the receipts.");
    setRows(res.data.receipts);
  }, [slug, q, method, status, from, to]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <HmsCard title="Receipts" icon={FileText} meaning="guests" description={seesAll ? "Every receipt the hotel has issued, in order." : "The receipts you have issued."}>
      <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative sm:col-span-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
          <input aria-label="Search receipts" placeholder="Receipt number, guest, room or reference" value={q} onChange={(e) => setQ(e.target.value)} className={`${hmsInput} pl-9`} />
        </div>
        <select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)} className={hmsInput}>
          <option value="">Any method</option>
          <option value="cash">Cash</option>
          <option value="pos">Card machine</option>
          <option value="transfer">Bank transfer</option>
        </select>
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={hmsInput}>
          <option value="all">Valid and cancelled</option>
          <option value="valid">Valid only</option>
          <option value="voided">Cancelled only</option>
        </select>
        <div className="flex gap-2">
          <input aria-label="From date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={hmsInput} />
          <input aria-label="To date" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={hmsInput} />
        </div>
      </div>
      <HmsAlert message={error} />
      {loading && rows.length === 0 ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-xl bg-slate-100" />)}</div>
      ) : rows.length === 0 ? (
        <HmsEmptyState bare icon={FileText} meaning="guests" title="No receipts yet" description="Receipts appear here as soon as a payment is recorded." />
      ) : (
        <ul className={`divide-y divide-slate-100 rounded-xl border border-slate-200 ${loading ? "opacity-60" : ""}`}>
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setOpen(r)} className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-3 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                <span className="min-w-0">
                  <span className={`block font-semibold text-slate-900 ${r.voidedAt ? "line-through" : ""}`}>{r.receiptNo}</span>
                  <span className="block truncate text-xs text-slate-600">{[r.guestName, r.roomCode ? `Room ${r.roomCode}` : null, dateTime(r.issuedAt), seesAll ? r.cashierName : null].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="flex items-center gap-2">
                  {r.voidedAt ? <HmsPill tone="red">Cancelled</HmsPill> : null}
                  <HmsPill tone="slate">{METHOD_LABEL[r.method] ?? r.method}</HmsPill>
                  <span className="font-bold tabular-nums text-slate-900">{fmt(r.amount, currency)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ReceiptDialog slug={slug} receipt={open} onClose={() => setOpen(null)} onChanged={(r) => { setOpen(r); setRows((rs) => rs.map((x) => (x.id === r.id ? r : x))); }} />
    </HmsCard>
  );
}
