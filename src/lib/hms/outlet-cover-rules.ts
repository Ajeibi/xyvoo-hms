/*
 * Days of cover and reorder for a point of sale (outlets plan 4.5, Phase 7). Pure, so the Reorder page, the
 * low-stock alert and the tests agree. The loader (outlet-cover.ts, not written yet) gathers the inputs.
 *
 * - Use in the window: units sold (sale minus voided-sale returns); for used-up products also waste.
 * - Average daily use = use ÷ days the outlet was open in the window (days with a shift; at least 1).
 * - Days of cover = on hand ÷ average daily use (in open days); stock-out date converts that to calendar days.
 * - Reorder point = the product's fixed reorder point, else average daily use × (lead days + safety days), rounded up.
 * - Suggested order: up to reorder point + 14 days of use (twice the reorder point when there is no use), minus
 *   what is on the shelf and what is already on order. Only offered once on hand is at or below the reorder point.
 * - Slow mover: on the shelf, no use in the window, and stocked since before the window started.
 */

export const COVER_WINDOWS = [7, 14, 28] as const;
export type CoverWindow = (typeof COVER_WINDOWS)[number];
export const isCoverWindow = (v: unknown): v is CoverWindow => v === 7 || v === 14 || v === 28;
export const DEFAULT_COVER_WINDOW: CoverWindow = 14;
/** Days of use a suggested order adds on top of the reorder point. */
export const ORDER_EXTRA_DAYS = 14;

export type CoverInput = {
  productId: string;
  name: string;
  kind: "stock" | "consumable";
  unit: string;
  onHand: number;
  avgCost: number;
  /** The product's fixed reorder point, if it has one. */
  fixedReorderPoint: number | null;
  leadDays: number;
  safetyDays: number;
  /** Units used in the window (already net of returns). */
  used: number;
  /** Units on orders that haven't arrived. */
  onOrder: number;
  /** True when the product had stock movements before the window started. */
  stockedBeforeWindow: boolean;
  lastSupplierId: string | null;
  lastCost: number | null;
};

export type CoverStatus = "out" | "reorder" | "on_order" | "ok" | "slow" | "no_use";

export type CoverRow = CoverInput & {
  avgDaily: number;
  daysOfCover: number | null;
  stockOutDate: string | null;
  reorderPoint: number | null;
  reorderSource: "fixed" | "auto" | null;
  below: boolean;
  suggestedQty: number;
  slow: boolean;
  value: number;
  status: CoverStatus;
};

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The first business date inside a window that ends on (and includes) `today`. */
export const windowStart = (today: string, window: number) => addDays(today, -(window - 1));

/** Net use of one movement: sales/returns count for every product, waste only for used-up ones. */
export function usageOf(kind: "stock" | "consumable", type: string, qty: number): number {
  if (type === "sale" || type === "refund") return -qty;
  if (type === "waste" && kind === "consumable") return -qty;
  return 0;
}

export function computeCover(row: CoverInput, opts: { openDays: number; windowDays: number; today: string }): CoverRow {
  const openDays = Math.max(1, Math.min(opts.openDays, opts.windowDays));
  const used = Math.max(0, row.used);
  const avgDaily = round(used / openDays, 4);
  const onHand = row.onHand;
  const value = round(Math.max(onHand, 0) * row.avgCost, 2);

  let reorderPoint: number | null = null;
  let reorderSource: CoverRow["reorderSource"] = null;
  if (row.fixedReorderPoint != null) {
    reorderPoint = row.fixedReorderPoint;
    reorderSource = "fixed";
  } else if (avgDaily > 0) {
    reorderPoint = Math.ceil(round(avgDaily * (row.leadDays + row.safetyDays), 3));
    reorderSource = "auto";
  }

  const daysOfCover = avgDaily > 0 ? round(Math.max(onHand, 0) / avgDaily, 1) : null;
  // Cover is counted in open days; a shop open 5 days in 7 runs out later on the calendar.
  const openShare = openDays / opts.windowDays;
  const stockOutDate =
    onHand <= 0 ? opts.today : daysOfCover == null ? null : addDays(opts.today, Math.floor(daysOfCover / Math.max(openShare, 1 / opts.windowDays)));

  const below = reorderPoint != null && onHand <= reorderPoint;
  let suggestedQty = 0;
  if (below && reorderPoint != null) {
    const target = avgDaily > 0 ? reorderPoint + avgDaily * ORDER_EXTRA_DAYS : Math.max(reorderPoint * 2, reorderPoint + 1);
    suggestedQty = Math.max(0, Math.ceil(round(target - Math.max(onHand, 0) - row.onOrder, 3)));
  }
  const slow = onHand > 0 && used === 0 && row.stockedBeforeWindow;

  let status: CoverStatus;
  if (onHand <= 0 && (used > 0 || reorderPoint != null)) status = row.onOrder > 0 ? "on_order" : "out";
  else if (below) status = suggestedQty > 0 ? "reorder" : "on_order";
  else if (slow) status = "slow";
  else if (used === 0) status = "no_use";
  else status = "ok";

  return { ...row, used, avgDaily, daysOfCover, stockOutDate, reorderPoint, reorderSource, below, suggestedQty, slow, value, status };
}

export const COVER_STATUS_LABELS: Record<CoverStatus, string> = {
  out: "Out of stock",
  reorder: "Reorder now",
  on_order: "On order",
  ok: "OK",
  slow: "Slow mover",
  no_use: "No sales yet",
};

/** Suggested orders grouped by the supplier each product last came from (null = no supplier yet). */
export function suggestedOrders(rows: CoverRow[]) {
  const groups = new Map<string | null, { supplierId: string | null; lines: { productId: string; qty: number; unitCost: number }[]; total: number }>();
  for (const r of rows) {
    if (r.suggestedQty <= 0) continue;
    const g = groups.get(r.lastSupplierId) ?? { supplierId: r.lastSupplierId, lines: [], total: 0 };
    const unitCost = r.lastCost ?? r.avgCost;
    g.lines.push({ productId: r.productId, qty: r.suggestedQty, unitCost });
    g.total = round(g.total + r.suggestedQty * unitCost, 2);
    groups.set(r.lastSupplierId, g);
  }
  return [...groups.values()];
}
