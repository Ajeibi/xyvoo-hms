"use client";

import { useState } from "react";
import { BookOpen, Landmark, Loader2, Scale } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import type { BooksOverview } from "@/lib/hms/outlet-accounting";
import { BALANCE_LABELS, LEDGER_ACCOUNT_LABELS, LEDGER_MANUAL_KINDS, LEDGER_MANUAL_LABELS } from "@/lib/hms/outlet-accounting-rules";

const dateLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

/** The books of a point of sale: which books today's money goes to, the hotel balance and settlements, and the separate ledger. */
export function OutletBooksClient({
  slug,
  outletId,
  outletName,
  paused,
  currency,
  initial,
}: {
  slug: string;
  outletId: string;
  outletName: string;
  paused: boolean;
  currency: string;
  initial: BooksOverview;
}) {
  const money = (n: number) => formatMoney(n, currency);
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [direction, setDirection] = useState<"hotel_paid_outlet" | "outlet_paid_hotel">("hotel_paid_outlet");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"cash" | "bank">("bank");
  const [note, setNote] = useState("");
  const [paidAmount, setPaidAmount] = useState("");
  const [paidWhat, setPaidWhat] = useState<"stock" | "expenses">("stock");
  const [paidNote, setPaidNote] = useState("");
  const [kind, setKind] = useState<(typeof LEDGER_MANUAL_KINDS)[number]>("expense");
  const [kindAmount, setKindAmount] = useState("");
  const [kindMethod, setKindMethod] = useState<"cash" | "bank">("cash");
  const [kindMemo, setKindMemo] = useState("");

  const separate = data.currentMode === "separate";
  const hasHotelBalance = separate || data.statement.length > 0;

  const call = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/hotel/outlets/${outletId}/books`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Something went wrong.");
      const fresh = await fetch(`/api/hotel/outlets/${outletId}/books?slug=${encodeURIComponent(slug)}`);
      const next = await fresh.json().catch(() => ({}));
      if (fresh.ok && next.overview) setData(next.overview);
      toastSuccess(done);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <HmsCard title="Whose books" icon={BookOpen} meaning="money">
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            Today&apos;s money goes to{" "}
            <strong className="text-slate-900">{separate ? `${outletName}'s own separate books` : "the hotel's books"}</strong>.{" "}
            {separate
              ? "The hotel's accounts are not touched, except for sales charged to a room, which the hotel collects and owes to this point of sale."
              : "Sales, cost of sales and stock post to the hotel's accounts under this point of sale's own line, and show in department profit and loss."}
          </p>
          {data.booksMode !== data.currentMode && data.booksModeFrom ? (
            <p className="text-amber-800">
              Changing to {data.booksMode === "separate" ? "separate" : "hotel"} books starts on {dateLabel(data.booksModeFrom)}. What was already booked stays where it was booked.
            </p>
          ) : null}
          <p className="text-slate-500">{data.booked} events booked so far (sales, voids, shifts, deliveries, waste, counts).</p>
        </div>
      </HmsCard>

      {data.issues.length > 0 ? (
        <HmsCard title="Not booked yet" description="These could not be booked. The till and stock were not affected." icon={Scale} meaning="money">
          <ul className="space-y-1 text-sm">
            {data.issues.map((i) => (
              <li key={i.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 py-1">
                <span className="font-medium text-slate-900">
                  {i.kind.replace("_", " ")} · {dateLabel(i.date)}
                </span>
                <span className="text-red-700">{i.error ?? "Unknown problem"}</span>
              </li>
            ))}
          </ul>
          <button type="button" className={`${hmsButton.secondary} mt-3`} disabled={busy || paused} onClick={() => void call({ action: "retry" }, "Booked again")}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Book again
          </button>
        </HmsCard>
      ) : null}

      {hasHotelBalance ? (
        <HmsCard title="Hotel balance" description="What the hotel and this point of sale owe each other. Payments are recorded here, never taken." icon={Landmark} meaning="money">
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <Stat label="Hotel owes the outlet" value={money(data.balance.hotelOwesOutlet)} hint="Sales charged to a room" />
            <Stat label="Outlet owes the hotel" value={money(data.balance.outletOwesHotel)} hint="Costs the hotel paid for it" />
            <Stat label="Net" value={`${money(Math.abs(data.balance.net))} ${data.balance.net > 0 ? "owed to the outlet" : data.balance.net < 0 ? "owed to the hotel" : ""}`.trim()} strong />
          </dl>

          {!paused ? (
            <div className="mt-5 grid gap-6 lg:grid-cols-2">
              <form
                className="space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await call({ action: "settle", direction, amount, method, note: note.trim() || undefined }, "Settlement recorded")) {
                    setAmount("");
                    setNote("");
                  }
                }}
              >
                <p className="text-sm font-semibold text-slate-800">Record a settlement</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <HmsField id="settle-dir" label="Who paid whom">
                    <select id="settle-dir" className={hmsInput} value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}>
                      <option value="hotel_paid_outlet">{BALANCE_LABELS.hotel_paid_outlet}</option>
                      <option value="outlet_paid_hotel">{BALANCE_LABELS.outlet_paid_hotel}</option>
                    </select>
                  </HmsField>
                  <HmsField id="settle-method" label="Paid by">
                    <select id="settle-method" className={hmsInput} value={method} onChange={(e) => setMethod(e.target.value as "cash" | "bank")}>
                      <option value="bank">Bank / transfer</option>
                      <option value="cash">Cash</option>
                    </select>
                  </HmsField>
                  <HmsField id="settle-amount" label={`Amount (${currency})`}>
                    <input id="settle-amount" className={hmsInput} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </HmsField>
                  <HmsField id="settle-note" label="Note" optional>
                    <input id="settle-note" className={hmsInput} value={note} onChange={(e) => setNote(e.target.value)} />
                  </HmsField>
                </div>
                <button type="submit" className={hmsButton.primary} disabled={busy || amount.trim() === ""}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Record settlement
                </button>
              </form>

              {separate ? (
                <form
                  className="space-y-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await call({ action: "hotel_paid_for", amount: paidAmount, what: paidWhat, note: paidNote }, "Recorded")) {
                      setPaidAmount("");
                      setPaidNote("");
                    }
                  }}
                >
                  <p className="text-sm font-semibold text-slate-800">The hotel paid for something for this point of sale</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <HmsField id="paid-what" label="It was">
                      <select id="paid-what" className={hmsInput} value={paidWhat} onChange={(e) => setPaidWhat(e.target.value as "stock" | "expenses")}>
                        <option value="stock">Stock</option>
                        <option value="expenses">A cost</option>
                      </select>
                    </HmsField>
                    <HmsField id="paid-amount" label={`Amount (${currency})`}>
                      <input id="paid-amount" className={hmsInput} inputMode="decimal" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} />
                    </HmsField>
                    <div className="sm:col-span-2">
                      <HmsField id="paid-note" label="What for">
                        <input id="paid-note" className={hmsInput} value={paidNote} onChange={(e) => setPaidNote(e.target.value)} placeholder="For example, 20 reams of paper from the hotel store account" />
                      </HmsField>
                    </div>
                  </div>
                  <button type="submit" className={hmsButton.secondary} disabled={busy || paidAmount.trim() === "" || paidNote.trim().length < 2}>
                    Add to what the outlet owes
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}
          {error ? <div className="mt-3"><HmsAlert message={error} /></div> : null}

          <div className="mt-6 overflow-x-auto">
            {data.statement.length === 0 ? (
              <p className="py-2 text-sm text-slate-600">Nothing between the hotel and this point of sale yet.</p>
            ) : (
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">What</th>
                    <th className="py-2 pr-3 text-right font-medium">Amount</th>
                    <th className="py-2 text-right font-medium">Balance (owed to outlet)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.statement.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100">
                      <td className="py-2 pr-3 whitespace-nowrap">{dateLabel(r.date)}</td>
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-900">{BALANCE_LABELS[r.direction]}{r.isReversal ? " (cancelled)" : ""}</span>
                        <span className="block text-xs text-slate-500">
                          {r.note ?? ""}{r.method ? ` · ${r.method === "cash" ? "cash" : "bank"}` : ""} · recorded by the {r.side}{r.by ? ` (${r.by})` : ""}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(r.amount)}</td>
                      <td className="py-2 text-right tabular-nums font-medium">{money(r.running)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </HmsCard>
      ) : null}

      {data.ledger ? (
        <HmsCard title={`${outletName}'s own books`} description="A small ledger: cash, bank, stock, sales, costs and what is owed to the hotel." icon={BookOpen} meaning="money">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
            {(Object.keys(LEDGER_ACCOUNT_LABELS) as (keyof typeof LEDGER_ACCOUNT_LABELS)[]).map((a) => (
              <Stat key={a} label={LEDGER_ACCOUNT_LABELS[a]} value={money(data.ledger!.balances[a])} />
            ))}
            <Stat label="Profit so far" value={money(data.ledger.profit)} strong />
          </dl>

          {separate && !paused ? (
            <form
              className="mt-5 grid gap-3 sm:grid-cols-[12rem_10rem_9rem_1fr_auto] sm:items-end"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await call({ action: "ledger_entry", kind, amount: kindAmount, method: kindMethod, memo: kindMemo }, "Entry added")) {
                  setKindAmount("");
                  setKindMemo("");
                }
              }}
            >
              <HmsField id="le-kind" label="Add an entry">
                <select id="le-kind" className={hmsInput} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                  {LEDGER_MANUAL_KINDS.map((k) => (
                    <option key={k} value={k}>{LEDGER_MANUAL_LABELS[k]}</option>
                  ))}
                </select>
              </HmsField>
              <HmsField id="le-amount" label={`Amount (${currency})`}>
                <input id="le-amount" className={hmsInput} inputMode="decimal" value={kindAmount} onChange={(e) => setKindAmount(e.target.value)} />
              </HmsField>
              <HmsField id="le-method" label="From / to">
                <select id="le-method" className={hmsInput} value={kindMethod} onChange={(e) => setKindMethod(e.target.value as "cash" | "bank")}>
                  <option value="cash">Cash</option>
                  <option value="bank">Bank</option>
                </select>
              </HmsField>
              <HmsField id="le-memo" label="What for">
                <input id="le-memo" className={hmsInput} value={kindMemo} onChange={(e) => setKindMemo(e.target.value)} />
              </HmsField>
              <button type="submit" className={hmsButton.secondary} disabled={busy || kindAmount.trim() === "" || kindMemo.trim().length < 2}>Add</button>
            </form>
          ) : null}

          <div className="mt-6 space-y-2">
            {data.ledger.entries.length === 0 ? (
              <p className="py-2 text-sm text-slate-600">No entries yet.</p>
            ) : (
              data.ledger.entries.map((e) => (
                <div key={e.id} className="rounded-lg border border-slate-100 px-3 py-2 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-medium text-slate-900">{e.memo}</span>
                    <span className="text-xs text-slate-500">{dateLabel(e.date)}{e.by ? ` · ${e.by}` : ""}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                    {e.lines.map((l, i) => (
                      <span key={i}>
                        {l.debit > 0 ? "Dr" : "Cr"} {LEDGER_ACCOUNT_LABELS[l.account]} <span className="tabular-nums">{money(l.debit > 0 ? l.debit : l.credit)}</span>
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </HmsCard>
      ) : null}

      {!hasHotelBalance && !data.ledger ? (
        <HmsPill tone="slate">In the hotel&apos;s books: see department profit and loss under Accounts for this point of sale&apos;s line.</HmsPill>
      ) : null}
    </div>
  );
}

function Stat({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-lg font-semibold text-slate-900" : "font-medium text-slate-900"}`}>{value}</dd>
      {hint ? <dd className="text-xs text-slate-500">{hint}</dd> : null}
    </div>
  );
}
