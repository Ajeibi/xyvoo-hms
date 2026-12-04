"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CalendarClock, Coins, Loader2, PackageX, ShoppingCart, Snail, TriangleAlert } from "lucide-react";
import { HmsAlert, HmsCard, HmsPill, HmsStatStrip, HmsStatTile, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import { COVER_STATUS_LABELS, COVER_WINDOWS, type CoverRow, type CoverStatus } from "@/lib/hms/outlet-cover-rules";
import type { CoverReport } from "@/lib/hms/outlet-cover";

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(n);
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const TONE: Record<CoverStatus, "red" | "amber" | "blue" | "green" | "slate"> = {
  out: "red",
  reorder: "amber",
  on_order: "blue",
  ok: "green",
  slow: "slate",
  no_use: "slate",
};
const ORDER: CoverStatus[] = ["out", "reorder", "on_order", "slow", "ok", "no_use"];

type Filter = "all" | "act" | "slow";

/**
 * Days of cover and reorder for a point of sale: how long each product will last at the recent rate, when it
 * runs out, its reorder point, and ready orders by supplier that open on the Deliveries page.
 */
export function OutletReorderClient({
  slug,
  outletId,
  canManage,
  paused,
  hotelBuys,
  currency,
  supplierNames,
  initial,
}: {
  slug: string;
  outletId: string;
  canManage: boolean;
  paused: boolean;
  hotelBuys: boolean;
  currency: string;
  supplierNames: Record<string, string>;
  initial: CoverReport;
}) {
  const [report, setReport] = useState(initial);
  const [filter, setFilter] = useState<Filter>("act");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const rows = report.rows;
  const tiles = useMemo(
    () => ({
      act: rows.filter((r) => r.status === "out" || r.status === "reorder").length,
      soon: rows.filter((r) => r.stockOutDate && r.daysOfCover != null && r.daysOfCover <= r.leadDays + r.safetyDays && r.status !== "out").length,
      slow: rows.filter((r) => r.slow),
      value: rows.reduce((s, r) => s + r.value, 0),
    }),
    [rows],
  );
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => (filter === "all" ? true : filter === "slow" ? r.slow : r.status === "out" || r.status === "reorder" || r.status === "on_order"))
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (a.daysOfCover ?? 1e9) - (b.daysOfCover ?? 1e9) || a.name.localeCompare(b.name));
  }, [rows, filter, search]);
  const nameOf = useMemo(() => new Map(rows.map((r) => [r.productId, r.name])), [rows]);

  const changeWindow = async (days: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/hotel/outlets/${outletId}/cover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, window: days }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; cover?: CoverReport };
      if (!res.ok || !data.cover) throw new Error(data.error || "Something went wrong.");
      setReport(data.cover);
      toastSuccess("Saved", `Averages now use the last ${days} days.`);
    } catch (err) {
      toastError("Could not save", (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deliveriesHref = (supplierId: string | null) => `/hms/${slug}/outlets/${outletId}/purchases?suggest=${supplierId ?? "none"}`;
  const supplierLabel = (id: string | null) => (id ? (supplierNames[id] ?? "Supplier") : "No supplier yet");

  return (
    <div className="space-y-6">
      {paused ? <HmsAlert message="This point of sale is paused, so no orders can be placed until it is switched back on." /> : null}
      <HmsStatStrip label="Reorder summary" columns={4}>
        <HmsStatTile
          label="To reorder now"
          value={String(tiles.act)}
          icon={TriangleAlert}
          meaning={tiles.act ? "attention" : "stock"}
          status={tiles.act ? "warning" : undefined}
          statusText={tiles.act ? "At or below reorder point" : undefined}
        />
        <HmsStatTile label="Run out before a delivery could arrive" value={String(tiles.soon)} icon={CalendarClock} meaning="stock" />
        <HmsStatTile label={`No sales in ${report.window} days`} value={String(tiles.slow.length)} icon={Snail} meaning="stock" />
        <HmsStatTile label="Stock value at cost" value={formatMoney(tiles.value, currency)} icon={Coins} meaning="money" />
      </HmsStatStrip>

      <p className="text-sm text-slate-600">
        Averages use the last {report.window} days ({fmtDay(report.from)} to {fmtDay(report.today)}), counting the {report.openDays} day{report.openDays === 1 ? "" : "s"} the till
        was open. Reorder point = average a day × (lead days + safety days), unless a product has a fixed one.
        {canManage && report.windowSaved ? (
          <span className="ml-2 inline-flex items-center gap-1">
            Use the last
            {COVER_WINDOWS.map((d) => (
              <button
                key={d}
                type="button"
                disabled={busy || paused || d === report.window}
                className={d === report.window ? hmsButton.primary : hmsButton.quiet}
                onClick={() => changeWindow(d)}
              >
                {d}
              </button>
            ))}
            days {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          </span>
        ) : null}
      </p>

      {report.orders.length > 0 ? (
        <HmsCard
          title="Suggested orders"
          description={
            hotelBuys
              ? "The hotel buys this point of sale's stock: send these as a request to hotel purchasing from Deliveries."
              : "Grouped by the supplier each product last came from. Opening one fills in a new order on Deliveries; check it before saving."
          }
          icon={ShoppingCart}
          meaning="stock"
        >
          <div className="space-y-3">
            {report.orders.map((o) => (
              <div key={o.supplierId ?? "none"} className="rounded-lg border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">{hotelBuys ? "Request to hotel purchasing" : supplierLabel(o.supplierId)}</span>
                  <span className="text-sm text-slate-600">about {formatMoney(o.total, currency)}</span>
                </div>
                <p className="mt-1 text-sm text-slate-700">{o.lines.map((l) => `${nameOf.get(l.productId) ?? "Item"} × ${fmtQty(l.qty)}`).join(", ")}</p>
                {!paused ? (
                  <Link href={deliveriesHref(hotelBuys ? null : o.supplierId)} className={`${hmsButton.secondary} mt-2`}>
                    Open as a new order
                  </Link>
                ) : null}
              </div>
            ))}
          </div>
        </HmsCard>
      ) : null}

      <HmsCard title="Days of cover" icon={PackageX} meaning="stock">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input className={hmsInput} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search products" aria-label="Search products" />
          <div className="flex shrink-0 gap-1" role="group" aria-label="Show">
            {(
              [
                ["act", "Needs action"],
                ["slow", "Slow movers"],
                ["all", "All"],
              ] as [Filter, string][]
            ).map(([key, label]) => (
              <button key={key} type="button" className={filter === key ? hmsButton.primary : hmsButton.quiet} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-600">
            {rows.length === 0 ? "No stock items yet." : filter === "act" ? "Nothing needs reordering right now." : filter === "slow" ? "No slow movers." : "Nothing matches."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Product</th>
                  <th className="py-2 pr-3 text-right font-medium">On hand</th>
                  <th className="py-2 pr-3 text-right font-medium">Used a day</th>
                  <th className="py-2 pr-3 text-right font-medium">Days of cover</th>
                  <th className="py-2 pr-3 font-medium">Runs out</th>
                  <th className="py-2 pr-3 text-right font-medium">Reorder point</th>
                  <th className="py-2 pr-3 text-right font-medium">On order</th>
                  <th className="py-2 text-right font-medium">Order</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <CoverLine key={r.productId} r={r} currency={currency} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>
    </div>
  );
}

function CoverLine({ r, currency }: { r: CoverRow; currency: string }) {
  return (
    <tr className="border-b border-slate-100">
      <td className="py-2 pr-3">
        <span className="font-medium text-slate-900">{r.name}</span>
        {r.kind === "consumable" ? <span className="block text-xs text-slate-500">Used up, not sold</span> : null}
        <span className="mt-0.5 block">
          <HmsPill tone={TONE[r.status]}>{COVER_STATUS_LABELS[r.status]}</HmsPill>
        </span>
        {r.slow ? <span className="block text-xs text-slate-500">{formatMoney(r.value, currency)} sitting on the shelf</span> : null}
      </td>
      <td className={`py-2 pr-3 text-right tabular-nums ${r.onHand <= 0 ? "font-semibold text-red-700" : ""}`}>
        {fmtQty(r.onHand)} {r.unit !== "each" ? r.unit : ""}
      </td>
      <td className="py-2 pr-3 text-right tabular-nums">{r.avgDaily ? fmtQty(r.avgDaily) : "—"}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{r.daysOfCover == null ? "—" : fmtQty(r.daysOfCover)}</td>
      <td className="py-2 pr-3">{r.onHand <= 0 ? "Now" : r.stockOutDate ? fmtDay(r.stockOutDate) : "—"}</td>
      <td className="py-2 pr-3 text-right tabular-nums">
        {r.reorderPoint == null ? "—" : fmtQty(r.reorderPoint)}
        {r.reorderSource ? <span className="block text-xs text-slate-500">{r.reorderSource === "fixed" ? "fixed" : `${r.leadDays}+${r.safetyDays} days`}</span> : null}
      </td>
      <td className="py-2 pr-3 text-right tabular-nums">{r.onOrder ? fmtQty(r.onOrder) : "—"}</td>
      <td className="py-2 text-right font-medium tabular-nums">{r.suggestedQty ? fmtQty(r.suggestedQty) : "—"}</td>
    </tr>
  );
}
