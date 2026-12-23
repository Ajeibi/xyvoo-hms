"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Banknote, CheckCircle2, Loader2, Minus, Plus, Printer, ScanLine, ShoppingCart, Trash2, X } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import {
  PAYMENT_METHODS,
  cartTotals,
  checkPayments,
  methodLabel,
  receiptNo,
  type GuestHit,
  type PaymentMethod,
  type Sale,
  type Shift,
  type TillProduct,
} from "@/lib/hms/outlet-till-rules";
import { basketMinutes, formatMinutes } from "@/lib/hms/outlet-service-rules";
import { PaymentConfirmationWait } from "@/components/hms/frontdesk/PaymentConfirmationWait";
import type { ConfirmationStatus, FallbackMode } from "@/lib/hms/payment-confirmation-shared";

type ConfirmFields = { paymentConfirmationId: string; confirmationFallback?: FallbackMode; fallbackPin?: string };
/** A refusal from the till, with what the server sent along (a payment waiting for accounting sends its status). */
class TillError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly confirmation: ConfirmationStatus | undefined,
  ) {
    super(message);
  }
}

type CartLine = { productId: string; qty: number };
type PayRow = { key: number; method: PaymentMethod; amount: string; tendered: string; guest: GuestHit | null };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const parse = (s: string) => (s.trim() === "" ? 0 : Number(s.replace(/,/g, "")));

/**
 * The till: scan or tap products into a sale, take payment (cash with change, POS, transfer, charge to an
 * in-house guest's room, or split between them), print the receipt. Selling needs an open shift.
 */
export function OutletTillClient({
  slug,
  outletId,
  outletName,
  canManage,
  paused,
  currency,
  categories,
  initialProducts,
  initialShift,
  initialSales,
  lastCount = null,
}: {
  slug: string;
  outletId: string;
  outletName: string;
  canManage: boolean;
  paused: boolean;
  currency: string;
  categories: { id: string; name: string }[];
  initialProducts: TillProduct[];
  initialShift: Shift | null;
  initialSales: Sale[];
  /** The last count here, while no till is open: the next person's float. */
  lastCount?: { amount: number; byName: string | null; closedAt: string } | null;
}) {
  const api = `/api/hotel/outlets/${outletId}/till`;
  const money = (n: number) => formatMoney(n, currency);
  const [products, setProducts] = useState(initialProducts);
  const [shift, setShift] = useState(initialShift);
  const [sales, setSales] = useState(initialSales);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discount, setDiscount] = useState("");
  const [note, setNote] = useState("");
  const [scan, setScan] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [rows, setRows] = useState<PayRow[]>([]);
  const [done, setDone] = useState<{ sale: Sale; change: number } | null>(null);
  const [float, setFloat] = useState(lastCount ? String(lastCount.amount) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voiding, setVoiding] = useState<{ saleId: string; reason: string } | null>(null);
  // CP-12: a payment the hotel wants accounting to confirm before the sale is completed.
  const [waiting, setWaiting] = useState<{ status: ConfirmationStatus; error: string | null } | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const lines = cart.map((l) => ({ ...l, product: byId.get(l.productId)! })).filter((l) => l.product);
  const totals = cartTotals(
    lines.map((l) => ({ qty: l.qty, price: l.product.price })),
    canManage ? parse(discount) : 0,
  );

  const q = scan.trim().toLowerCase();
  const visible = useMemo(
    () =>
      products.filter(
        (p) =>
          (!category || p.categoryId === category) &&
          (!q || p.name.toLowerCase().includes(q) || p.barcode?.toLowerCase() === q || p.sku?.toLowerCase() === q),
      ),
    [products, category, q],
  );

  useEffect(() => {
    if (shift && !paying && !done) scanRef.current?.focus();
  }, [shift, paying, done]);

  const call = async (body: Record<string, unknown>) => {
    const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new TillError(data.error || "Something went wrong.", data.code, data.confirmation);
    return data;
  };

  const refresh = async () => {
    const res = await fetch(`${api}?slug=${encodeURIComponent(slug)}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { shift: Shift | null; products: TillProduct[]; sales: Sale[] };
    setShift(data.shift);
    setProducts(data.products);
    setSales(data.sales);
  };

  const add = (p: TillProduct) => {
    setDone(null);
    setCart((c) => {
      const found = c.find((l) => l.productId === p.id);
      return found ? c.map((l) => (l.productId === p.id ? { ...l, qty: l.qty + 1 } : l)) : [...c, { productId: p.id, qty: 1 }];
    });
  };
  const setQty = (productId: string, qty: number) =>
    setCart((c) => (qty <= 0 ? c.filter((l) => l.productId !== productId) : c.map((l) => (l.productId === productId ? { ...l, qty } : l))));

  const onScan = () => {
    if (!q) return;
    const hit = products.find((p) => p.barcode?.toLowerCase() === q || p.sku?.toLowerCase() === q) ?? (visible.length === 1 ? visible[0] : null);
    if (hit) {
      add(hit);
      setScan("");
    } else if (!visible.length) {
      toastError("Not found", `Nothing here matches “${scan.trim()}”.`);
    }
  };

  const short = lines.filter((l) => l.product.kind === "stock" && l.product.onHand != null && l.qty > l.product.onHand);
  // Time items (Phase 8): the time this sale buys, so the attendant can set the PC for it.
  const timeSold = basketMinutes(lines.map((l) => ({ qty: l.qty, minutes: l.product.minutes ?? null })));

  const startPaying = () => {
    setError("");
    setWaiting(null);
    setRows([{ key: Date.now(), method: "cash", amount: String(totals.total), tendered: "", guest: null }]);
    setPaying(true);
  };

  const payState = checkPayments(
    totals.total,
    rows.map((r) => ({
      method: r.method,
      amount: parse(r.amount),
      tendered: r.method === "cash" && r.tendered.trim() ? parse(r.tendered) : null,
      reservationId: r.guest?.reservationId ?? null,
    })),
  );

  const complete = async (confirm?: ConfirmFields) => {
    if (!shift) return;
    if (!payState.ok) return setError(payState.error);
    setBusy(true);
    setError("");
    try {
      const data = (await call({
        action: "sale",
        ...(confirm ?? {}),
        shiftId: shift.id,
        lines: lines.map((l) => ({ productId: l.productId, qty: l.qty })),
        discount: totals.discount,
        note: note.trim() || null,
        payments: rows.map((r) => ({
          method: r.method,
          amount: parse(r.amount),
          tendered: r.method === "cash" && r.tendered.trim() ? parse(r.tendered) : null,
          reservationId: r.guest?.reservationId ?? null,
        })),
      })) as { sale: Sale; change: number };
      setWaiting(null);
      setDone({ sale: data.sale, change: data.change });
      // On a phone the result sits below the products: bring it into view so the change due is seen.
      requestAnimationFrame(() => document.getElementById("till-sale")?.scrollIntoView({ behavior: "smooth", block: "start" }));
      setCart([]);
      setDiscount("");
      setNote("");
      setPaying(false);
      void refresh();
    } catch (err) {
      if (err instanceof TillError && err.code === "awaiting_confirmation" && err.confirmation) {
        setWaiting({ status: err.confirmation, error: confirm && !/waiting for accounting/i.test(err.message) ? err.message : null });
      } else {
        setWaiting(null);
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  const openTill = async () => {
    setBusy(true);
    setError("");
    try {
      const data = (await call({ action: "open", openingFloat: parse(float) })) as { shift: Shift };
      setShift(data.shift);
      setSales([]);
      window.dispatchEvent(new Event("hms-shift-changed"));
      toastSuccess("Shift opened", `Float ${money(data.shift.openingFloat)}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doVoid = async () => {
    if (!voiding) return;
    setBusy(true);
    try {
      await call({ action: "void", saleId: voiding.saleId, reason: voiding.reason });
      toastSuccess("Sale voided", "Stock is back on the shelf.");
      setVoiding(null);
      if (done?.sale.id === voiding.saleId) setDone(null);
      void refresh();
    } catch (err) {
      toastError("Couldn't void", (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (paused) return <HmsAlert message="This point of sale is paused, so nothing can be sold until an owner or admin switches it back on." />;

  if (!shift) {
    return (
      <HmsCard title="Open the till" description="Count the cash in the drawer and enter it as the opening float. Everyone at this counter sells into the same shift." icon={Banknote} meaning="money">
        <div className="flex max-w-md flex-col gap-3 sm:flex-row sm:items-end">
          <HmsField id="till-float" label={`Opening float (${currency})`}>
            <input id="till-float" className={hmsInput} inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0" />
          </HmsField>
          <button type="button" className={hmsButton.primary} disabled={busy} onClick={openTill}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Open shift
          </button>
        </div>
        <p className="mt-3 text-xs text-slate-600">
          {lastCount
            ? `Taking over: ${lastCount.byName ?? "the last person"} counted ${money(lastCount.amount)} at ${new Date(lastCount.closedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Check it and change the float if the drawer holds something else.`
            : "Opening the till starts your shift. Closing it with a count ends your shift."}
        </p>
        {error ? <div className="mt-3"><HmsAlert message={error} /></div> : null}
      </HmsCard>
    );
  }

  const shiftTotal = sales.filter((s) => s.status === "completed").reduce((t, s) => t + s.total, 0);

  const toSale = () => document.getElementById("till-sale")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const itemCount = lines.reduce((n, l) => n + l.qty, 0);

  return (
    <div className="space-y-4 pb-20 lg:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-sm">
        <span className="text-slate-700">
          Shift opened {time(shift.openedAt)} by <strong className="text-slate-900">{shift.openedByName ?? "staff"}</strong> · {sales.filter((s) => s.status === "completed").length} sales ·{" "}
          <strong className="text-slate-900">{money(shiftTotal)}</strong>
        </span>
        <Link href={`/hms/${slug}/outlets/${outletId}/shifts`} className={hmsButton.small}>
          Close shift
        </Link>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        {/* Products */}
        <HmsCard title="Products" icon={ScanLine} meaning="stock">
          <div className="space-y-3">
            <input
              ref={scanRef}
              className={hmsInput}
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onScan();
                }
              }}
              placeholder="Scan a barcode or type a name, then Enter"
              aria-label="Scan or search"
              autoComplete="off"
            />
            {categories.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={() => setCategory(null)} className={`rounded-full border px-3 py-1 text-xs font-medium ${!category ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-700"}`}>
                  All
                </button>
                {categories.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(category === c.id ? null : c.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${category === c.id ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-700"}`}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            ) : null}
            {visible.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-600">{products.length ? "Nothing matches." : "No products to sell yet. Add them on the Products page."}</p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                {visible.slice(0, 120).map((p) => {
                  const out = p.kind === "stock" && (p.onHand ?? 0) <= 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => add(p)}
                      disabled={out}
                      className="flex min-h-20 flex-col justify-between rounded-xl border border-slate-200 bg-white p-3 text-left text-sm shadow-sm transition hover:border-blue-400 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="line-clamp-2 font-medium text-slate-900">{p.name}</span>
                      <span className="mt-1 flex items-center justify-between gap-1">
                        <span className="font-semibold tabular-nums text-slate-900">{money(p.price)}</span>
                        {p.kind === "stock" ? <span className={`text-xs ${out ? "text-red-700" : "text-slate-500"}`}>{out ? "None left" : `${fmtQty(p.onHand ?? 0)} left`}</span> : null}
                        {p.minutes ? <span className="text-xs text-slate-500">{formatMinutes(p.minutes)}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </HmsCard>

        {/* Sale */}
        <div id="till-sale" className="scroll-mt-20 space-y-4">
          {done ? (
            <HmsCard title={`Sale ${receiptNo(done.sale.number)} done`} icon={CheckCircle2} meaning="money">
              <div className="space-y-3 text-sm">
                <p className="text-2xl font-semibold tabular-nums text-slate-900">{money(done.sale.total)}</p>
                {(() => {
                  const m = basketMinutes(done.sale.lines.map((l) => ({ qty: l.qty, minutes: products.find((p) => p.id === l.productId)?.minutes ?? null })));
                  return m > 0 ? <p className="rounded-lg bg-blue-50 px-3 py-2 text-base font-semibold text-blue-900">Time bought: {formatMinutes(m)}</p> : null;
                })()}
                {done.change > 0 ? (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-base font-semibold text-amber-900">Give change: {money(done.change)}</p>
                ) : null}
                <p className="text-slate-600">{done.sale.payments.map((p) => `${methodLabel(p.method)}${p.guest ? ` (${p.guest})` : ""} ${money(p.amount)}`).join(" · ")}</p>
                <div className="flex flex-wrap gap-2">
                  <a href={`/hms/${slug}/outlets/${outletId}/till/receipt/${done.sale.id}`} target="_blank" rel="noreferrer" className={hmsButton.secondary}>
                    <Printer className="h-4 w-4" aria-hidden /> Print receipt
                  </a>
                  <button type="button" className={hmsButton.primary} onClick={() => setDone(null)}>
                    New sale
                  </button>
                </div>
              </div>
            </HmsCard>
          ) : null}

          <HmsCard title="This sale" icon={ShoppingCart} meaning="money">
            {lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-600">Scan or tap a product to start.</p>
            ) : (
              <div className="space-y-3">
                <ul className="divide-y divide-slate-100">
                  {lines.map((l) => (
                    <li key={l.productId} className="flex items-center gap-2 py-2 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-slate-900">{l.product.name}</span>
                        <span className="text-xs text-slate-500">{money(l.product.price)} each</span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <button type="button" className={hmsButton.small} aria-label={`One less ${l.product.name}`} onClick={() => setQty(l.productId, l.qty - 1)}>
                          <Minus className="h-3.5 w-3.5" aria-hidden />
                        </button>
                        <span className="w-8 text-center tabular-nums">{fmtQty(l.qty)}</span>
                        <button type="button" className={hmsButton.small} aria-label={`One more ${l.product.name}`} onClick={() => setQty(l.productId, l.qty + 1)}>
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </span>
                      <span className="w-24 text-right font-semibold tabular-nums">{money(l.qty * l.product.price)}</span>
                      <button type="button" className={hmsButton.quiet} aria-label={`Remove ${l.product.name}`} onClick={() => setQty(l.productId, 0)}>
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
                {timeSold > 0 ? (
                  <p className="rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-900">Time bought: {formatMinutes(timeSold)}</p>
                ) : null}
                {short.length ? (
                  <HmsAlert message={`Not enough on the shelf: ${short.map((l) => `${l.product.name} (${fmtQty(l.product.onHand ?? 0)} left)`).join(", ")}.`} />
                ) : null}
                {canManage ? (
                  <HmsField id="till-discount" label={`Discount (${currency})`}>
                    <input id="till-discount" className={hmsInput} inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
                  </HmsField>
                ) : null}
                <dl className="space-y-1 text-sm">
                  {totals.discount > 0 ? (
                    <>
                      <div className="flex justify-between text-slate-600"><dt>Subtotal</dt><dd className="tabular-nums">{money(totals.subtotal)}</dd></div>
                      <div className="flex justify-between text-slate-600"><dt>Discount</dt><dd className="tabular-nums">-{money(totals.discount)}</dd></div>
                    </>
                  ) : null}
                  <div className="flex justify-between text-lg font-semibold text-slate-900"><dt>Total</dt><dd className="tabular-nums">{money(totals.total)}</dd></div>
                </dl>

                {!paying ? (
                  <div className="flex gap-2">
                    <button type="button" className={`${hmsButton.primary} flex-1`} disabled={short.length > 0} onClick={startPaying}>
                      Take payment
                    </button>
                    <button type="button" className={hmsButton.secondary} onClick={() => setCart([])}>
                      Clear
                    </button>
                  </div>
                ) : (
                  <Payment
                    slug={slug}
                    api={api}
                    rows={rows}
                    setRows={setRows}
                    total={totals.total}
                    payState={payState}
                    money={money}
                    note={note}
                    setNote={setNote}
                  />
                )}
                {error ? <HmsAlert message={error} /> : null}
                {paying && waiting ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3">
                    <PaymentConfirmationWait
                      slug={slug}
                      place="outlet"
                      initial={waiting.status}
                      busy={busy}
                      serverError={waiting.error}
                      onGoAhead={(fields) => void complete(fields)}
                      onBack={() => setWaiting(null)}
                    />
                  </div>
                ) : null}
                {paying && !waiting ? (
                  <div className="flex gap-2">
                    <button type="button" className={`${hmsButton.primary} flex-1`} disabled={busy || !payState.ok} onClick={() => void complete()}>
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Complete sale
                    </button>
                    <button type="button" className={hmsButton.secondary} onClick={() => setPaying(false)}>
                      Back
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </HmsCard>

          <HmsCard title="Sales this shift">
            {sales.length === 0 ? (
              <p className="py-3 text-sm text-slate-600">No sales yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-sm">
                {sales.slice(0, 30).map((s) => (
                  <li key={s.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        <a href={`/hms/${slug}/outlets/${outletId}/till/receipt/${s.id}`} target="_blank" rel="noreferrer" className="font-medium text-slate-900 hover:underline">
                          {receiptNo(s.number)}
                        </a>{" "}
                        <span className="text-slate-500">{time(s.createdAt)} · {s.payments.map((p) => methodLabel(p.method)).join(" + ")}</span>
                      </span>
                      <span className="inline-flex items-center gap-2">
                        {s.status === "voided" ? <HmsPill tone="red">Voided</HmsPill> : null}
                        <span className={`tabular-nums ${s.status === "voided" ? "text-slate-400 line-through" : "font-semibold"}`}>{money(s.total)}</span>
                        {canManage && s.status === "completed" ? (
                          <button type="button" className={hmsButton.quiet} aria-label={`Void ${receiptNo(s.number)}`} onClick={() => setVoiding({ saleId: s.id, reason: "" })}>
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        ) : null}
                      </span>
                    </div>
                    {voiding?.saleId === s.id ? (
                      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                        <input className={hmsInput} value={voiding.reason} onChange={(e) => setVoiding({ ...voiding, reason: e.target.value })} placeholder="Why is it being voided?" aria-label="Void reason" />
                        <button type="button" className={hmsButton.small} disabled={busy || voiding.reason.trim().length < 3} onClick={doVoid}>
                          Void sale
                        </button>
                        <button type="button" className={hmsButton.quiet} onClick={() => setVoiding(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </HmsCard>
        </div>
      </div>
      {lines.length > 0 || done ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur lg:hidden">
          <button type="button" onClick={toSale} className={`${hmsButton.primary} w-full justify-between`}>
            <span>{done && lines.length === 0 ? `Sale ${receiptNo(done.sale.number)} done${done.change > 0 ? `, change ${money(done.change)}` : ""}` : `${fmtQty(itemCount)} item${itemCount === 1 ? "" : "s"} · ${money(totals.total)}`}</span>
            <span>{done && lines.length === 0 ? "View" : "Go to payment"}</span>
          </button>
        </div>
      ) : null}
      <p className="text-xs text-slate-500">{outletName}: payments are recorded here, the money goes through your own cash drawer, POS terminal or bank.</p>
    </div>
  );
}

function Payment({
  slug,
  api,
  rows,
  setRows,
  total,
  payState,
  money,
  note,
  setNote,
}: {
  slug: string;
  api: string;
  rows: PayRow[];
  setRows: (r: PayRow[]) => void;
  total: number;
  payState: ReturnType<typeof checkPayments>;
  money: (n: number) => string;
  note: string;
  setNote: (s: string) => void;
}) {
  const update = (key: number, patch: Partial<PayRow>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const left = Math.max(total - rows.reduce((s, r) => s + parse(r.amount), 0), 0);

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
      {rows.map((r) => (
        <div key={r.key} className="space-y-2 rounded-lg bg-white p-3 shadow-sm">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Payment method">
            {PAYMENT_METHODS.map((m) => (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={r.method === m.key}
                onClick={() => update(r.key, { method: m.key, guest: m.key === "room" ? r.guest : null })}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${r.method === m.key ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-800"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className={`grid gap-2 ${r.method === "cash" ? "grid-cols-2" : "grid-cols-1"}`}>
            <HmsField id={`pay-amount-${r.key}`} label="Amount">
              <input id={`pay-amount-${r.key}`} className={hmsInput} inputMode="decimal" value={r.amount} onChange={(e) => update(r.key, { amount: e.target.value })} />
            </HmsField>
            {r.method === "cash" ? (
              <HmsField id={`pay-tendered-${r.key}`} label="Cash handed over">
                <input id={`pay-tendered-${r.key}`} className={hmsInput} inputMode="decimal" value={r.tendered} onChange={(e) => update(r.key, { tendered: e.target.value })} placeholder={r.amount} />
              </HmsField>
            ) : null}
          </div>
          {r.method === "cash" ? (
            <div className="flex flex-wrap gap-1.5">
              {[...new Set([parse(r.amount), Math.ceil(parse(r.amount) / 1000) * 1000, Math.ceil(parse(r.amount) / 5000) * 5000])]
                .filter((n) => n > 0)
                .map((n) => (
                  <button key={n} type="button" className={hmsButton.small} onClick={() => update(r.key, { tendered: String(n) })}>
                    {money(n)}
                  </button>
                ))}
            </div>
          ) : null}
          {r.method === "room" ? <GuestPicker slug={slug} api={api} value={r.guest} onChange={(guest) => update(r.key, { guest })} /> : null}
          {rows.length > 1 ? (
            <button type="button" className={hmsButton.danger} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
              Remove this payment
            </button>
          ) : null}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <button
          type="button"
          className={hmsButton.quiet}
          disabled={left <= 0}
          onClick={() => setRows([...rows, { key: Date.now(), method: "pos", amount: String(Math.round(left * 100) / 100), tendered: "", guest: null }])}
        >
          <Plus className="h-4 w-4" aria-hidden /> Split payment
        </button>
        {payState.change > 0 ? <span className="font-semibold text-amber-800">Change {money(payState.change)}</span> : null}
        {!payState.ok ? <span className="text-red-700">{payState.error}</span> : null}
      </div>
      <input className={hmsInput} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note on the receipt (optional)" aria-label="Note" maxLength={300} />
    </div>
  );
}

function GuestPicker({ slug, api, value, onChange }: { slug: string; api: string; value: GuestHit | null; onChange: (g: GuestHit | null) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<GuestHit[] | null>(null);
  const [loading, setLoading] = useState(false);

  const search = async () => {
    if (!q.trim()) return;
    setLoading(true);
    try {
      const res = await fetch(`${api}?slug=${encodeURIComponent(slug)}&guests=${encodeURIComponent(q.trim())}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { guests?: GuestHit[] };
      setHits(data.guests ?? []);
    } finally {
      setLoading(false);
    }
  };

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm">
        <span>
          <strong>{value.guestName}</strong>
          {value.roomCode ? `, room ${value.roomCode}` : ""}
        </span>
        <button type="button" className={hmsButton.quiet} onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          className={hmsInput}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          placeholder="Room number or guest name"
          aria-label="Find the guest"
        />
        <button type="button" className={hmsButton.small} onClick={search} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Find"}
        </button>
      </div>
      {hits && hits.length === 0 ? <p className="text-sm text-slate-600">No checked-in guest matches.</p> : null}
      {hits?.length ? (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white text-sm">
          {hits.map((h) => (
            <li key={h.reservationId}>
              <button type="button" className="flex w-full justify-between px-3 py-2 text-left hover:bg-slate-50" onClick={() => onChange(h)}>
                <span className="font-medium text-slate-900">{h.guestName}</span>
                <span className="text-slate-600">{h.roomCode ? `Room ${h.roomCode}` : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
