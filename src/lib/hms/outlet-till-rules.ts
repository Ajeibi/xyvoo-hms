import { z } from "zod";

/*
 * The till of a point of sale (outlets plan, Phase 4): types, request shapes, plain-words errors and the sums the
 * till screen shows. Pure, so the screen and the server agree. The database function outlet_record_sale has the
 * final say on prices, totals and stock.
 */

export type PaymentMethod = "cash" | "pos" | "transfer" | "room";

export const PAYMENT_METHODS: { key: PaymentMethod; label: string }[] = [
  { key: "cash", label: "Cash" },
  { key: "pos", label: "POS" },
  { key: "transfer", label: "Transfer" },
  { key: "room", label: "Charge to room" },
];

export const methodLabel = (m: string) => PAYMENT_METHODS.find((p) => p.key === m)?.label ?? m;

export type Shift = {
  id: string;
  status: "open" | "closed";
  openingFloat: number;
  openedByName: string | null;
  openedAt: string;
  businessDate: string;
  expectedCash: number | null;
  countedCash: number | null;
  overShort: number | null;
  closeNote: string | null;
  closedByName: string | null;
  closedAt: string | null;
};

export type ShiftSummary = Shift & {
  sales: number;
  voided: number;
  total: number;
  byMethod: Record<PaymentMethod, number>;
  /** Cash in the drawer now: float + cash taken (an open shift's running figure). */
  cashInDrawer: number;
};

export type TillProduct = {
  id: string;
  name: string;
  barcode: string | null;
  sku: string | null;
  kind: "stock" | "service";
  categoryId: string | null;
  price: number;
  onHand: number | null;
  /** A time item's length in minutes ("1 hour browsing" = 60), else null (outlets plan, Phase 8). */
  minutes?: number | null;
};

export type SaleLine = { productId: string; name: string; kind: string; qty: number; unitPrice: number; lineTotal: number };
export type SalePayment = { method: PaymentMethod; amount: number; tendered: number | null; changeGiven: number; guest: string | null };

export type Sale = {
  id: string;
  number: number;
  status: "completed" | "voided";
  subtotal: number;
  discount: number;
  total: number;
  note: string | null;
  soldByName: string | null;
  createdAt: string;
  businessDate: string;
  voidedByName: string | null;
  voidReason: string | null;
  lines: SaleLine[];
  payments: SalePayment[];
};

export type GuestHit = { reservationId: string; guestName: string; roomCode: string | null };

export const receiptNo = (n: number) => `#${String(n).padStart(4, "0")}`;

const money = z.coerce.number().finite().min(0, "Can't be below 0.").max(1_000_000_000);

export const SaleSchema = z.object({
  shiftId: z.string().uuid(),
  lines: z
    .array(z.object({ productId: z.string().uuid(), qty: z.coerce.number().finite().positive("Enter a quantity above 0.").max(100_000) }))
    .min(1, "Add something to the sale first.")
    .max(500),
  discount: money.default(0),
  payments: z
    .array(
      z.object({
        method: z.enum(["cash", "pos", "transfer", "room"]),
        amount: money,
        tendered: money.nullish(),
        reservationId: z.string().uuid().nullish(),
      }),
    )
    .min(1, "Choose how the customer paid.")
    .max(6),
  note: z.string().trim().max(300).nullish(),
});
export type SaleInput = z.infer<typeof SaleSchema>;

export const VoidSchema = z.object({ saleId: z.string().uuid(), reason: z.string().trim().min(3, "Say why the sale is being voided.").max(300) });
export const OpenShiftSchema = z.object({ openingFloat: money.default(0) });
export const CloseShiftSchema = z.object({ shiftId: z.string().uuid(), countedCash: money, note: z.string().trim().max(500).nullish() });

const round2 = (n: number) => Math.round(n * 100) / 100;

/** What the cart adds up to. */
export function cartTotals(lines: { qty: number; price: number }[], discount: number) {
  const subtotal = round2(lines.reduce((s, l) => s + round2(l.qty * l.price), 0));
  const d = Math.min(Math.max(round2(discount || 0), 0), subtotal);
  return { subtotal, discount: d, total: round2(subtotal - d) };
}

/**
 * Checks the payments against the total before sending. Cash may be handed over above its share (change given);
 * every method together must cover the total exactly. Only one room charge per sale.
 */
export function checkPayments(total: number, payments: { method: PaymentMethod; amount: number; tendered?: number | null; reservationId?: string | null }[]) {
  const paid = round2(payments.reduce((s, p) => s + (p.amount > 0 ? p.amount : 0), 0));
  const cash = payments.find((p) => p.method === "cash");
  const change = cash && cash.tendered != null ? round2(Math.max(cash.tendered - cash.amount, 0)) : 0;
  if (payments.filter((p) => p.method === "room").length > 1) return { ok: false as const, error: "Charge only one room per sale.", paid, change };
  if (payments.some((p) => p.method === "room" && p.amount > 0 && !p.reservationId)) return { ok: false as const, error: "Choose the guest to charge.", paid, change };
  if (cash && cash.tendered != null && cash.tendered < cash.amount) return { ok: false as const, error: "Cash handed over is less than the cash part.", paid, change };
  if (paid !== round2(total)) return { ok: false as const, error: paid < total ? "The payments don't cover the total yet." : "The payments are more than the total.", paid, change };
  return { ok: true as const, paid, change };
}

export function tillErrorMessage(message: string | undefined | null): string {
  const m = message ?? "";
  const detail = (code: string) => m.split(`${code}:`)[1]?.split(/\r?\n/)[0]?.trim() ?? "";
  if (m.includes("OUTLET_SHIFT_NOT_OPEN")) return "There is no open shift. Open a shift before selling.";
  if (m.includes("OUTLET_SALE_EMPTY")) return "Add something to the sale first.";
  if (m.includes("OUTLET_SALE_PRODUCT")) return "One of those items is no longer for sale here. Remove it and try again.";
  if (m.includes("OUTLET_SALE_DISCOUNT")) return "The discount can't be more than the sale.";
  if (m.includes("OUTLET_SALE_PAID_WRONG")) {
    const total = Number(detail("OUTLET_SALE_PAID_WRONG"));
    return `The payments must add up to the total${Number.isFinite(total) ? ` (${total.toLocaleString("en-GB")})` : ""}.`;
  }
  if (m.includes("OUTLET_SALE_TENDERED")) return "Cash handed over is less than the cash part.";
  if (m.includes("OUTLET_SALE_GUEST")) return "That guest isn't checked in, so the sale can't go on their room.";
  if (m.includes("OUTLET_SALE_PAYMENT_METHOD")) return "Unknown payment method.";
  if (m.includes("OUTLET_SALE_ALREADY_VOIDED")) return "That sale has already been voided.";
  if (m.includes("OUTLET_SALE_SHIFT_CLOSED")) return "That sale's shift is closed, so it can't be voided any more.";
  if (m.includes("OUTLET_SALE_UNKNOWN")) return "Unknown sale.";
  if (m.includes("OUTLET_STOCK_SHORT")) return `Not enough ${detail("OUTLET_STOCK_SHORT") || "stock"} on the shelf for that sale.`;
  if (m.includes("idx_outlet_shifts_one_open")) return "A shift is already open here.";
  if (/outlet_shifts|outlet_sales|outlet_record_sale/.test(m) && /does not exist|could not find/i.test(m)) {
    return "The till isn't switched on yet. The database update (20270101100000) hasn't been run.";
  }
  return m || "Something went wrong.";
}
