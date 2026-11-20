"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Receipt, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { PinField, cashierApi, dateTime, fmt, METHOD_LABEL, useClientRef } from "@/components/hms/cashier/cashier-ui";
import { ReceiptDialog } from "@/components/hms/cashier/ReceiptDialog";
import { BUCKET_LABEL } from "@/lib/hms/cashier/shared";
import type { CashierFolio, SettleBucket, SettleRow } from "@/lib/hms/cashier/folios";
import type { ReceiptRow } from "@/lib/hms/cashier/receipts";
import type { CashierSettings } from "@/lib/hms/cashier/settings";

type Leg = { method: "cash" | "pos" | "transfer"; amount: string; reference: string; posTerminalId?: string };
type Terminal = { id: string; name: string };
const BUCKETS: (SettleBucket | "all")[] = ["all", "departing_today", "owing", "part_paid", "city_ledger"];
const GROUP_LABEL = { charge: "Charges", tax: "Taxes", deposit: "Deposits", payment: "Payments", refund: "Refunds", discount: "Discounts" } as const;

/** The cashier's list of bills to settle, and the settle dialog (restricted bill, split payment, change, refund, receipts). */
export function FoliosClient({ slug, currency, settings, initialRows, hasOpenShift }: { slug: string; currency: string; settings: CashierSettings; initialRows: SettleRow[]; hasOpenShift: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [q, setQ] = useState("");
  const [bucket, setBucket] = useState<SettleBucket | "all">("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [min, setMin] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const first = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const p = new URLSearchParams({ slug, bucket });
    if (q.trim()) p.set("q", q.trim());
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (min) p.set("min", min);
    const res = await cashierApi<{ rows: SettleRow[] }>(`/api/hotel/cashier/folios?${p}`, "GET");
    setLoading(false);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't load the bills.");
    setRows(res.data.rows);
  }, [slug, bucket, q, from, to, min]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="space-y-4">
      {!hasOpenShift ? <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">Your shift is closed. You can look at bills, but you need to open a shift (on the Overview page) before you record a payment.</p> : null}
      <HmsCard title="Bills to settle" icon={Receipt} meaning="rooms" description="Guests who still owe, and bills on account.">
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
            <input aria-label="Search by guest, room or folio number" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Guest, room or folio number" className={`${hmsInput} pl-9`} />
          </div>
          <input aria-label="Departing from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={hmsInput} />
          <input aria-label="Departing to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={hmsInput} />
          <input aria-label="Owing at least" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d.]/g, ""))} placeholder="Owing at least" className={hmsInput} />
        </div>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Show">
          {BUCKETS.map((b) => (
            <button key={b} type="button" aria-pressed={bucket === b} onClick={() => setBucket(b)} className={`rounded-full border px-3 py-1 text-sm font-medium ${bucket === b ? "border-sky-600 bg-sky-50 text-sky-900" : "border-slate-200 bg-white text-slate-700"}`}>
              {b === "all" ? "All" : BUCKET_LABEL[b]}
            </button>
          ))}
        </div>
        <HmsAlert message={error} />
        {loading && rows.length === 0 ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-slate-100" />)}</div>
        ) : rows.length === 0 ? (
          <HmsEmptyState bare icon={Receipt} meaning="rooms" title="No bills to settle" description="Nothing matches. Clear the filters, or there is nothing owing right now." />
        ) : (
          <ul className={`divide-y divide-slate-100 rounded-xl border border-slate-200 ${loading ? "opacity-60" : ""}`}>
            {rows.map((r) => (
              <li key={r.reservationId}>
                <button type="button" onClick={() => setOpenId(r.reservationId)} className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-3 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-900">{r.guestName}{r.room ? ` · Room ${r.room}` : ""}</span>
                    <span className="block text-xs text-slate-600">{r.folioNumber ?? r.confirmationCode} · leaves {r.departureDate}{r.paid > 0 ? ` · paid ${fmt(r.paid, currency)}` : ""}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <HmsPill tone={r.bucket === "owing" ? "red" : r.bucket === "city_ledger" ? "blue" : r.bucket === "part_paid" ? "amber" : "slate"}>{BUCKET_LABEL[r.bucket]}</HmsPill>
                    <span className="font-bold tabular-nums text-slate-900">{fmt(r.bucket === "city_ledger" ? r.onAccount : r.balance, currency)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </HmsCard>
      {openId ? <SettleDialog slug={slug} currency={currency} settings={settings} reservationId={openId} hasOpenShift={hasOpenShift} onClose={() => { setOpenId(null); load(); router.refresh(); }} /> : null}
    </div>
  );
}

function SettleDialog({ slug, currency, settings, reservationId, hasOpenShift, onClose }: { slug: string; currency: string; settings: CashierSettings; reservationId: string; hasOpenShift: boolean; onClose: () => void }) {
  const [folio, setFolio] = useState<CashierFolio | null>(null);
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [terminals, setTerminals] = useState<Terminal[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [legs, setLegs] = useState<Leg[]>([{ method: "cash", amount: "", reference: "" }]);
  const [note, setNote] = useState("");
  const [done, setDone] = useState<{ receipts: ReceiptRow[]; change: number; balanceAfter: number } | null>(null);
  const [viewing, setViewing] = useState<ReceiptRow | null>(null);
  const [refund, setRefund] = useState<{ amount: string; method: "cash" | "pos"; reason: string; pin: string; posReference: string } | null>(null);
  const [needsPin, setNeedsPin] = useState(false);
  const clientRef = useClientRef(true);

  const load = useCallback(async () => {
    const res = await cashierApi<{ folio: CashierFolio; receipts: ReceiptRow[]; terminals?: Terminal[] }>(`/api/hotel/cashier/folios/${reservationId}?slug=${encodeURIComponent(slug)}`, "GET");
    if (res.error || !res.data) return setError(res.error ?? "Couldn't load the bill.");
    setFolio(res.data.folio);
    setReceipts(res.data.receipts);
    setTerminals(res.data.terminals ?? []);
  }, [reservationId, slug]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await cashierApi<{ folio: CashierFolio; receipts: ReceiptRow[]; terminals?: Terminal[] }>(`/api/hotel/cashier/folios/${reservationId}?slug=${encodeURIComponent(slug)}`, "GET");
      if (cancelled) return;
      if (res.error || !res.data) return setError(res.error ?? "Couldn't load the bill.");
      setFolio(res.data.folio);
      setReceipts(res.data.receipts);
      setTerminals(res.data.terminals ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [reservationId, slug]);

  const methods = (["cash", "pos", "transfer"] as const).filter((m) => settings.paymentMethods[m]);
  const owed = folio ? Math.max(0, folio.balance) : 0;
  const cashLeg = legs.find((l) => l.method === "cash");
  const otherTotal = legs.filter((l) => l.method !== "cash").reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const cashNeeded = Math.max(0, Math.round((owed - otherTotal) * 100) / 100);
  const change = cashLeg ? Math.max(0, Math.round(((Number(cashLeg.amount) || 0) - cashNeeded) * 100) / 100) : 0;
  const covered = Math.round((otherTotal + Math.min(Number(cashLeg?.amount) || 0, cashNeeded)) * 100) / 100;
  const remaining = Math.round((owed - covered) * 100) / 100;
  const grouped = useMemo(() => {
    const g: Record<string, CashierFolio["lines"]> = {};
    for (const l of folio?.lines ?? []) (g[l.group] ??= []).push(l);
    return g;
  }, [folio]);

  function setLeg(i: number, patch: Partial<Leg>) {
    setLegs((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }
  function addLeg() {
    const used = new Set(legs.map((l) => l.method));
    const next = methods.find((m) => m === "pos" || m === "transfer" ? true : !used.has(m));
    setLegs([...legs, { method: next ?? "pos", amount: "", reference: "" }]);
  }

  async function pay() {
    setBusy(true);
    setError("");
    const res = await cashierApi<{ receipts: ReceiptRow[]; changeGiven: number; balanceAfter: number }>("/api/hotel/cashier/payments", "POST", {
      slug,
      reservationId,
      legs: legs.map((l) => ({ method: l.method, amount: Number(l.amount), reference: l.reference.trim() || undefined, posTerminalId: l.method === "pos" ? l.posTerminalId || (terminals.length === 1 ? terminals[0].id : undefined) : undefined })),
      note: note.trim() || undefined,
      clientRef,
    });
    setBusy(false);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't record the payment.");
    setDone({ receipts: res.data.receipts, change: res.data.changeGiven, balanceAfter: res.data.balanceAfter });
    load();
  }

  async function giveRefund() {
    if (!refund) return;
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/refunds", "POST", {
      slug,
      reservationId,
      amount: Number(refund.amount),
      method: refund.method,
      reason: refund.reason,
      posReference: refund.posReference || undefined,
      approvalPin: refund.pin || undefined,
    });
    setBusy(false);
    if (res.requiresPin) setNeedsPin(true);
    if (res.error) return setError(res.error);
    setRefund(null);
    setNeedsPin(false);
    load();
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{folio ? `${folio.guestName}${folio.room ? ` · Room ${folio.room}` : ""}` : "Bill"}</DialogTitle>
            <DialogDescription>{folio ? `${folio.folioNumber ?? folio.confirmationCode} · ${folio.arrival} to ${folio.departure}` : "Loading the bill…"}</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          {!folio ? (
            <div className="space-y-2" aria-busy="true"><div className="h-6 animate-pulse rounded bg-slate-100" /><div className="h-24 animate-pulse rounded bg-slate-100" /></div>
          ) : done ? (
            <div className="space-y-3">
              <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                Payment recorded. {done.balanceAfter > 0.005 ? `${fmt(done.balanceAfter, currency)} is still owing.` : "The bill is settled."}
                {done.change > 0 ? ` Give back ${fmt(done.change, currency)} change.` : ""}
              </p>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
                {done.receipts.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span>{r.receiptNo} · {METHOD_LABEL[r.method] ?? r.method} · {fmt(r.amount, currency)}</span>
                    <button type="button" className={hmsButton.small} onClick={() => setViewing(r)}>Open receipt</button>
                  </li>
                ))}
              </ul>
              <button type="button" className={hmsButton.secondary} onClick={onClose}>Done</button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200">
                {(Object.keys(GROUP_LABEL) as (keyof typeof GROUP_LABEL)[]).filter((g) => grouped[g]?.length).map((g) => (
                  <div key={g} className="border-b border-slate-100 px-3 py-2 last:border-b-0">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">{GROUP_LABEL[g]}</p>
                    <ul className="mt-1 space-y-0.5 text-sm">
                      {grouped[g].map((l) => (
                        <li key={l.id} className={`flex justify-between gap-3 ${l.voided ? "text-slate-400 line-through" : "text-slate-800"}`}>
                          <span className="min-w-0 truncate">{l.description}{l.method ? ` (${METHOD_LABEL[l.method] ?? l.method})` : ""}</span>
                          <span className="shrink-0 tabular-nums">{fmt(Math.abs(l.amount), currency)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                <div className="flex items-center justify-between bg-slate-50 px-3 py-2 font-bold text-slate-900">
                  <span>{folio.balance < -0.005 ? "Overpaid by" : "Balance owing"}</span>
                  <span className="tabular-nums">{fmt(Math.abs(folio.balance), currency)}</span>
                </div>
                {folio.onAccount > 0.005 ? <p className="px-3 py-2 text-xs text-slate-600">{fmt(folio.onAccount, currency)} more is billed to an account and isn&apos;t collected here.</p> : null}
              </div>

              {folio.blocked && folio.balance >= -0.005 ? (
                <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">{folio.blocked}</p>
              ) : folio.balance > 0.005 && !folio.blocked ? (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900">Take payment</h3>
                  {legs.map((l, i) => (
                    <div key={i} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[10rem_1fr_1fr_auto]">
                      <select aria-label="Method" value={l.method} onChange={(e) => setLeg(i, { method: e.target.value as Leg["method"] })} className={hmsInput}>
                        {methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
                      </select>
                      <input aria-label={l.method === "cash" ? "Cash received" : "Amount"} inputMode="decimal" placeholder={l.method === "cash" ? "Cash received" : "Amount"} value={l.amount} onChange={(e) => setLeg(i, { amount: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} />
                      {l.method === "cash" ? <span className="self-center text-xs text-slate-600">{change > 0 ? `Change to give: ${fmt(change, currency)}` : "No change"}</span> : <input aria-label={l.method === "pos" ? "Card slip number" : "Transfer reference"} placeholder={l.method === "pos" ? "Slip number" : "Transfer reference"} value={l.reference} onChange={(e) => setLeg(i, { reference: e.target.value })} className={hmsInput} maxLength={120} />}
                      {legs.length > 1 ? <button type="button" className={hmsButton.quiet} onClick={() => setLegs(legs.filter((_, j) => j !== i))}>Remove</button> : <span />}
                      {l.method === "pos" && terminals.length > 1 ? (
                        <select aria-label="Card machine" value={l.posTerminalId ?? ""} onChange={(e) => setLeg(i, { posTerminalId: e.target.value })} className={`${hmsInput} sm:col-span-4`}>
                          <option value="">Which card machine took it?</option>
                          {terminals.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      ) : null}
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    {legs.length < 4 ? <button type="button" className={hmsButton.small} onClick={addLeg}>Split: add another payment</button> : null}
                    <button type="button" className={hmsButton.small} onClick={() => setLegs(legs.length === 1 ? [{ ...legs[0], amount: String(owed) }] : legs)}>Fill the full balance</button>
                  </div>
                  <input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className={hmsInput} maxLength={300} />
                  <p className="text-sm text-slate-700">
                    Covers <strong>{fmt(covered, currency)}</strong> of {fmt(owed, currency)}
                    {remaining > 0.005 ? <>; <strong>{fmt(remaining, currency)}</strong> will still be owing (part payment).</> : ". The bill will be settled."}
                  </p>
                  <HmsAlert message={error} />
                  <button type="button" className={hmsButton.primary} disabled={busy || !hasOpenShift || legs.every((l) => !Number(l.amount))} onClick={pay}>Record payment</button>
                  {!hasOpenShift ? <p className="text-xs text-amber-800">Open your shift first.</p> : null}
                </div>
              ) : null}

              {folio.balance < -0.005 ? (
                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-sm text-amber-900">The guest has paid {fmt(Math.abs(folio.balance), currency)} too much.</p>
                  {refund ? (
                    <div className="space-y-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <input aria-label="Refund amount" inputMode="decimal" value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value.replace(/[^\d.]/g, "") })} className={hmsInput} placeholder="Amount" />
                        <select aria-label="Refund method" value={refund.method} onChange={(e) => setRefund({ ...refund, method: e.target.value as "cash" | "pos" })} className={hmsInput}><option value="cash">Cash</option><option value="pos">Card machine</option></select>
                      </div>
                      {refund.method === "pos" ? <input aria-label="Card slip number" placeholder="Slip number" value={refund.posReference} onChange={(e) => setRefund({ ...refund, posReference: e.target.value })} className={hmsInput} /> : null}
                      <input aria-label="Reason" placeholder="Why is it given back?" value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} className={hmsInput} maxLength={200} />
                      {needsPin ? <PinField id="refund-pin" value={refund.pin} onChange={(v) => setRefund({ ...refund, pin: v })} /> : null}
                      <div className="flex gap-2">
                        <button type="button" className={hmsButton.primary} disabled={busy || !Number(refund.amount) || !refund.reason.trim() || !hasOpenShift} onClick={giveRefund}>Give back</button>
                        <button type="button" className={hmsButton.secondary} onClick={() => { setRefund(null); setNeedsPin(false); }}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" className={hmsButton.secondary} onClick={() => setRefund({ amount: String(Math.abs(folio.balance)), method: "cash", reason: "", pin: "", posReference: "" })}>Refund the extra</button>
                  )}
                </div>
              ) : null}

              {receipts.length > 0 ? (
                <div>
                  <h3 className="mb-1 text-sm font-semibold text-slate-900">Receipts on this bill</h3>
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
                    {receipts.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
                        <span className={r.voidedAt ? "text-slate-500 line-through" : ""}>{r.receiptNo} · {METHOD_LABEL[r.method] ?? r.method} · {fmt(r.amount, currency)} · {dateTime(r.issuedAt)}</span>
                        <button type="button" className={hmsButton.small} onClick={() => setViewing(r)}>Open</button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <ReceiptDialog slug={slug} receipt={viewing} onClose={() => { setViewing(null); load(); }} onChanged={(r) => setReceipts((rs) => rs.map((x) => (x.id === r.id ? r : x)))} />
    </>
  );
}
