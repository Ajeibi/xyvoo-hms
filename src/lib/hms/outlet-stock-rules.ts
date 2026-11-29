import { z } from "zod";

/*
 * A point of sale's stock: shapes, validation, the plain-words errors and the cost maths. Pure, so the screens,
 * the routes and the tests agree. The database functions (migration 20261229120000) do the real moving; the
 * maths here mirrors them for previews and tests. Plan: docs/HMS_OUTLETS_PLAN.md (Phase 3).
 */

export type MovementType = "opening" | "receipt" | "sale" | "refund" | "count_adjust" | "waste";

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  opening: "Opening stock",
  receipt: "Delivery",
  sale: "Sold",
  refund: "Returned by customer",
  count_adjust: "Count difference",
  waste: "Waste",
};

export type StockRow = {
  productId: string;
  name: string;
  barcode: string | null;
  kind: "stock" | "consumable";
  unit: string;
  categoryId: string | null;
  onHand: number;
  avgCost: number;
  reorderPoint: number | null;
  active: boolean;
  /** True once the product has any movement (opening stock is then done through a count). */
  hasMovements: boolean;
};

export type StockMovement = {
  id: string;
  productId: string;
  qty: number;
  type: MovementType;
  unitCost: number;
  onHandAfter: number;
  note: string | null;
  actorName: string | null;
  businessDate: string;
  createdAt: string;
};

export type Supplier = { id: string; name: string; phone: string | null; email: string | null; notes: string | null; active: boolean };

export type PurchaseLine = { id: string; productId: string; qtyOrdered: number; qtyReceived: number | null; unitCost: number };

export type Purchase = {
  id: string;
  supplierId: string | null;
  reference: string | null;
  status: "ordered" | "received" | "cancelled";
  expectedDate: string | null;
  note: string | null;
  totalCost: number;
  createdByName: string | null;
  receivedByName: string | null;
  receivedAt: string | null;
  createdAt: string;
  lines: PurchaseLine[];
};

export type CountLine = { id: string; productId: string; expected: number; counted: number | null; unitCost: number };

export type StockCount = {
  id: string;
  status: "open" | "submitted" | "approved" | "cancelled";
  scope: string | null;
  note: string | null;
  varianceValue: number | null;
  createdByName: string | null;
  submittedByName: string | null;
  approvedByName: string | null;
  createdAt: string;
  approvedAt: string | null;
  lines: CountLine[];
};

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

/** The weighted average cost after receiving `qty` at `price` (the database function does the same). */
export function weightedAverageCost(onHand: number, avgCost: number, qty: number, price: number): number {
  const base = Math.max(onHand, 0);
  if (base + qty <= 0) return price;
  return round((base * avgCost + qty * price) / (base + qty), 4);
}

/** A count's difference per line (counted - expected) and its value at cost; uncounted lines are skipped. */
export function countVariance(lines: Pick<CountLine, "expected" | "counted" | "unitCost">[]) {
  let units = 0;
  let value = 0;
  let linesOff = 0;
  for (const l of lines) {
    if (l.counted == null) continue;
    const diff = l.counted - l.expected;
    if (diff !== 0) linesOff++;
    units += diff;
    value += diff * l.unitCost;
  }
  return { units: round(units, 3), value: round(value, 2), linesOff, uncounted: lines.filter((l) => l.counted == null).length };
}

/** The total of a purchase as ordered (or as received once it is). */
export function purchaseTotal(lines: Pick<PurchaseLine, "qtyOrdered" | "qtyReceived" | "unitCost">[]): number {
  return round(lines.reduce((s, l) => s + (l.qtyReceived ?? l.qtyOrdered) * l.unitCost, 0), 2);
}

/** Database errors in plain words (codes raised by the functions in migration 20261229120000). */
export function stockErrorMessage(message: string | undefined | null): string {
  const m = message ?? "";
  const detail = (code: string) => m.split(`${code}:`)[1]?.split(/\r?\n/)[0]?.trim() ?? "";
  if (m.includes("OUTLET_STOCK_SHORT")) return `Not enough ${detail("OUTLET_STOCK_SHORT") || "stock"} on the shelf for that.`;
  if (m.includes("OUTLET_OPENING_EXISTS")) return `${detail("OUTLET_OPENING_EXISTS") || "That product"} already has stock records. Use a stock count to correct it.`;
  if (m.includes("OUTLET_PRODUCT_UNKNOWN")) return "One of those products isn't a stock item of this point of sale.";
  if (m.includes("OUTLET_PURCHASE_NOT_OPEN")) return "That delivery has already been received or cancelled.";
  if (m.includes("OUTLET_PURCHASE_UNKNOWN")) return "Unknown purchase.";
  if (m.includes("OUTLET_COUNT_NOT_SUBMITTED")) return "Only a submitted count can be approved.";
  if (m.includes("OUTLET_COUNT_UNKNOWN")) return "Unknown stock count.";
  if (/outlet_stock|outlet_purchases|outlet_counts|outlet_suppliers/.test(m) && /does not exist|could not find/i.test(m)) {
    return "Stock isn't switched on yet. The database update (20261229120000) hasn't been run.";
  }
  return m || "Something went wrong.";
}

const qty = z.coerce.number().finite().positive("Enter a quantity above 0.").max(1_000_000);
const cost = z.coerce.number().finite().min(0, "Can't be below 0.").max(1_000_000_000);

export const OpeningSchema = z.object({
  lines: z.array(z.object({ productId: z.string().uuid(), qty, unitCost: cost })).min(1).max(1000),
});

export const WasteSchema = z.object({
  productId: z.string().uuid(),
  qty,
  reason: z.string().trim().min(2, "Say why (broken, expired, used...).").max(200),
});

export const SupplierSchema = z.object({
  name: z.string().trim().min(1, "Give the supplier a name.").max(120),
  phone: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(40).nullable()),
  email: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().email("That email doesn't look right.").max(200).nullable()),
  notes: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(500).nullable()),
});

export const PurchaseSchema = z.object({
  supplierId: z.string().uuid().nullable(),
  reference: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(80).nullable()),
  expectedDate: z.preprocess((v) => (v === "" ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional()),
  note: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : null), z.string().max(500).nullable()),
  lines: z.array(z.object({ productId: z.string().uuid(), qty, unitCost: cost })).min(1, "Add at least one product.").max(500),
  /** Received now (a delivery that has just arrived) rather than ordered for later. */
  receiveNow: z.boolean().default(false),
});

export const ReceiveSchema = z.object({
  lines: z.array(z.object({ lineId: z.string().uuid(), qtyReceived: z.coerce.number().finite().min(0).max(1_000_000), unitCost: cost })).max(500),
});

export const CountLinesSchema = z.object({
  lines: z
    .array(z.object({ lineId: z.string().uuid(), counted: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().finite().min(0).max(1_000_000).nullable()) }))
    .max(5000),
});
