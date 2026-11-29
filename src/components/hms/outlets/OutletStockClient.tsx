"use client";

import { Fragment, useMemo, useState } from "react";
import { Coins, History, Loader2, PackagePlus, Trash2, TriangleAlert, Warehouse } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, HmsStatStrip, HmsStatTile, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import { MOVEMENT_LABELS, type StockMovement, type StockRow } from "@/lib/hms/outlet-stock-rules";

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);

/**
 * What is on a point of sale's shelf: quantity, cost, value and what is running low, with each product's history.
 * The HOD (or an owner/admin) also records opening stock and waste here.
 */
export function OutletStockClient({
  slug,
  outletId,
  canManage,
  paused,
  currency,
  initialStock,
}: {
  slug: string;
  outletId: string;
  canManage: boolean;
  paused: boolean;
  currency: string;
  initialStock: StockRow[];
}) {
  const api = `/api/hotel/outlets/${outletId}/stock`;
  const writable = canManage && !paused;
  const [stock, setStock] = useState(initialStock);
  const [search, setSearch] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [history, setHistory] = useState<{ productId: string; rows: StockMovement[] | null } | null>(null);
  const [waste, setWaste] = useState<{ productId: string; qty: string; reason: string } | null>(null);
  const [opening, setOpening] = useState<Record<string, { qty: string; cost: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isLow = (s: StockRow) => s.reorderPoint != null && s.onHand <= s.reorderPoint;
  const active = stock.filter((s) => s.active);
  const totals = useMemo(
    () => ({
      items: active.filter((s) => s.onHand > 0).length,
      value: active.reduce((sum, s) => sum + Math.max(s.onHand, 0) * s.avgCost, 0),
      low: active.filter(isLow).length,
    }),
    [active],
  );
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return active.filter((s) => (!lowOnly || isLow(s)) && (!q || s.name.toLowerCase().includes(q) || s.barcode?.includes(q)));
  }, [active, search, lowOnly]);
  const withoutOpening = active.filter((s) => !s.hasMovements);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; stock?: StockRow[] };
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    if (data.stock) setStock(data.stock);
  };

  const showHistory = async (productId: string) => {
    if (history?.productId === productId) return setHistory(null);
    setHistory({ productId, rows: null });
    const res = await fetch(`${api}?slug=${encodeURIComponent(slug)}&product=${productId}`, { cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as { movements?: StockMovement[] };
    setHistory({ productId, rows: data.movements ?? [] });
  };

  const saveWaste = async () => {
    if (!waste) return;
    setBusy(true);
    setError("");
    try {
      await post({ action: "waste", productId: waste.productId, qty: waste.qty, reason: waste.reason });
      toastSuccess("Waste recorded");
      setWaste(null);
      setHistory(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveOpening = async () => {
    if (!opening) return;
    const lines = Object.entries(opening)
      .filter(([, v]) => Number(v.qty) > 0)
      .map(([productId, v]) => ({ productId, qty: v.qty, unitCost: v.cost || "0" }));
    if (!lines.length) return setError("Enter a quantity for at least one product.");
    setBusy(true);
    setError("");
    try {
      await post({ action: "opening", lines });
      toastSuccess("Opening stock recorded", `${lines.length} product${lines.length === 1 ? "" : "s"}.`);
      setOpening(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {paused ? <HmsAlert message="This point of sale is paused, so its stock can't be changed until it is switched back on." /> : null}
      <HmsStatStrip label="Stock summary" columns={3}>
        <HmsStatTile label="Products in stock" value={String(totals.items)} icon={Warehouse} meaning="stock" />
        <HmsStatTile label="Stock value at cost" value={formatMoney(totals.value, currency)} icon={Coins} meaning="money" />
        <HmsStatTile
          label="Running low"
          value={String(totals.low)}
          icon={TriangleAlert}
          meaning={totals.low ? "attention" : "stock"}
          status={totals.low ? "warning" : undefined}
          statusText={totals.low ? "Reorder soon" : undefined}
        />
      </HmsStatStrip>

      {writable && withoutOpening.length > 0 ? (
        <HmsCard
          title="Opening stock"
          description={`${withoutOpening.length} product${withoutOpening.length === 1 ? " has" : "s have"} no stock recorded yet. Enter what is on the shelf now and what each cost. After this, deliveries and counts change the stock.`}
          icon={PackagePlus}
          meaning="stock"
        >
          {opening ? (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[28rem] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-3 font-medium">Product</th>
                      <th className="py-2 pr-3 font-medium">On the shelf</th>
                      <th className="py-2 font-medium">Cost each ({currency})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {withoutOpening.map((s) => (
                      <tr key={s.productId} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-medium text-slate-900">{s.name}</td>
                        <td className="py-2 pr-3">
                          <input
                            className={hmsInput}
                            inputMode="decimal"
                            aria-label={`${s.name} quantity`}
                            value={opening[s.productId]?.qty ?? ""}
                            onChange={(e) => setOpening({ ...opening, [s.productId]: { qty: e.target.value, cost: opening[s.productId]?.cost ?? String(s.avgCost || "") } })}
                          />
                        </td>
                        <td className="py-2">
                          <input
                            className={hmsInput}
                            inputMode="decimal"
                            aria-label={`${s.name} cost`}
                            value={opening[s.productId]?.cost ?? String(s.avgCost || "")}
                            onChange={(e) => setOpening({ ...opening, [s.productId]: { qty: opening[s.productId]?.qty ?? "", cost: e.target.value } })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {error ? <HmsAlert message={error} /> : null}
              <div className="flex gap-2">
                <button type="button" className={hmsButton.primary} disabled={busy} onClick={saveOpening}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Save opening stock
                </button>
                <button type="button" className={hmsButton.secondary} onClick={() => setOpening(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className={hmsButton.secondary} onClick={() => (setError(""), setOpening({}))}>
              Enter opening stock
            </button>
          )}
        </HmsCard>
      ) : null}

      <HmsCard title="On the shelf" icon={Warehouse} meaning="stock">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input className={hmsInput} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or barcode" aria-label="Search stock" />
          <label className="flex shrink-0 items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Running low only
          </label>
        </div>
        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-600">{active.length ? "Nothing matches." : "No stock items yet. Add products of the kind “Stock item” first."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Product</th>
                  <th className="py-2 pr-3 text-right font-medium">On hand</th>
                  <th className="py-2 pr-3 text-right font-medium">Cost each</th>
                  <th className="py-2 pr-3 text-right font-medium">Value</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <Fragment key={s.productId}>
                    <tr className="border-b border-slate-100">
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-900">{s.name}</span>
                        {s.kind === "consumable" ? <span className="block text-xs text-slate-500">Used up, not sold</span> : null}
                        {isLow(s) ? <HmsPill tone="amber">Running low</HmsPill> : null}
                      </td>
                      <td className={`py-2 pr-3 text-right tabular-nums ${s.onHand < 0 ? "font-semibold text-red-700" : ""}`}>
                        {fmtQty(s.onHand)} {s.unit !== "each" ? s.unit : ""}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatMoney(s.avgCost, currency)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatMoney(Math.max(s.onHand, 0) * s.avgCost, currency)}</td>
                      <td className="py-2 text-right">
                        <span className="inline-flex gap-1">
                          <button type="button" className={hmsButton.quiet} onClick={() => showHistory(s.productId)}>
                            <History className="h-4 w-4" aria-hidden /> History
                          </button>
                          {writable && s.onHand > 0 ? (
                            <button type="button" className={hmsButton.quiet} onClick={() => (setError(""), setWaste({ productId: s.productId, qty: "", reason: "" }))}>
                              <Trash2 className="h-4 w-4" aria-hidden /> Waste
                            </button>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                    {waste?.productId === s.productId ? (
                      <tr>
                        <td colSpan={5} className="bg-slate-50 px-3 py-3">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_1fr_auto_auto] sm:items-end">
                            <HmsField id={`w-qty-${s.productId}`} label="How many">
                              <input id={`w-qty-${s.productId}`} className={hmsInput} inputMode="decimal" value={waste.qty} onChange={(e) => setWaste({ ...waste, qty: e.target.value })} />
                            </HmsField>
                            <HmsField id={`w-why-${s.productId}`} label="Why">
                              <input id={`w-why-${s.productId}`} className={hmsInput} value={waste.reason} placeholder="Broken, expired, used..." onChange={(e) => setWaste({ ...waste, reason: e.target.value })} />
                            </HmsField>
                            <button type="button" className={hmsButton.primary} disabled={busy} onClick={saveWaste}>
                              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Record waste
                            </button>
                            <button type="button" className={hmsButton.secondary} onClick={() => setWaste(null)}>
                              Cancel
                            </button>
                          </div>
                          {error ? (
                            <div className="mt-2">
                              <HmsAlert message={error} />
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ) : null}
                    {history?.productId === s.productId ? (
                      <tr>
                        <td colSpan={5} className="bg-slate-50 px-3 py-3">
                          {history.rows === null ? (
                            <p className="text-sm text-slate-600">Loading…</p>
                          ) : history.rows.length === 0 ? (
                            <p className="text-sm text-slate-600">No stock records yet.</p>
                          ) : (
                            <ul className="space-y-1 text-sm">
                              {history.rows.map((m) => (
                                <li key={m.id} className="flex flex-wrap justify-between gap-x-4">
                                  <span>
                                    <span className="font-medium">{MOVEMENT_LABELS[m.type]}</span> {m.qty > 0 ? "+" : ""}
                                    {fmtQty(m.qty)}
                                    {m.note && m.note !== MOVEMENT_LABELS[m.type] ? <span className="text-slate-500"> · {m.note}</span> : null}
                                  </span>
                                  <span className="text-slate-500">
                                    {m.businessDate} · {m.actorName ?? "—"} · left {fmtQty(m.onHandAfter)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>
    </div>
  );
}
