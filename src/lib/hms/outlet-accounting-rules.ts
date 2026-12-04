import { z } from "zod";

/*
 * Accounting of a point of sale (outlets plan, Phase 5). Pure: which books an event goes to, the lines each event
 * makes in the hotel journal or in a separate-books outlet's own ledger, and the "hotel balance". The loaders and
 * the booking itself are in outlet-accounting.ts.
 *
 *   Hotel books     sales, cost of sales and stock post to the hotel's accounts; every line is tagged with the outlet
 *                   (journal_entry_lines.outlet_id) so department P&L shows it as its own row. A charge to a room is
 *                   already booked as revenue by night audit (its folio line has the department "outlet"), so the sale
 *                   only moves that revenue from the untagged line to the outlet's line.
 *   Separate books  the same events go to the outlet's own ledger. A charge to a room also takes the revenue out of the
 *                   hotel's revenue and holds it as "Due to outlets" until the hotel settles with the outlet.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

// --- which books --------------------------------------------------------------------------------------------

export type BooksMode = "hotel" | "separate";
export type BooksInfo = { booksMode: BooksMode; booksModeFrom: string | null; booksModeBefore: BooksMode | null; accountingFrom: string | null };

/** The books an event of this business date belongs to: a switch counts from `booksModeFrom` (next business day), never before. */
export function booksModeOn(info: Pick<BooksInfo, "booksMode" | "booksModeFrom" | "booksModeBefore">, date: string): BooksMode {
  if (!info.booksModeFrom || !info.booksModeBefore) return info.booksMode;
  return date >= info.booksModeFrom ? info.booksMode : info.booksModeBefore;
}

// --- accounts -----------------------------------------------------------------------------------------------

/** Hotel chart codes the outlet postings use (1150 and 2150 are added when missing). */
export const HOTEL_CODES = {
  cash: "1000",
  bank: "1010",
  pos: "1020",
  inventory: "1400",
  dueFromOutlets: "1150",
  payable: "2000",
  dueToOutlets: "2150",
  equity: "3000",
  roomRevenue: "4200",
  cashOver: "4300",
  costOfSales: "5000",
  stockLoss: "5010",
  cashShort: "5500",
} as const;
export type HotelCode = (typeof HOTEL_CODES)[keyof typeof HOTEL_CODES];

export const EXTRA_HOTEL_ACCOUNTS: { code: string; name: string; type: "asset" | "liability" }[] = [
  { code: HOTEL_CODES.dueFromOutlets, name: "Due from Outlets", type: "asset" },
  { code: HOTEL_CODES.dueToOutlets, name: "Due to Outlets", type: "liability" },
];

/** The fixed chart of a separate-books outlet. */
export const LEDGER_ACCOUNTS = ["cash", "bank", "stock", "sales", "cost_of_sales", "expenses", "hotel_balance", "payables", "equity"] as const;
export type LedgerAccount = (typeof LEDGER_ACCOUNTS)[number];
export const LEDGER_ACCOUNT_LABELS: Record<LedgerAccount, string> = {
  cash: "Cash",
  bank: "POS / bank",
  stock: "Stock",
  sales: "Sales",
  cost_of_sales: "Cost of sales",
  expenses: "Expenses (incl. stock loss)",
  hotel_balance: "Hotel balance",
  payables: "Suppliers owed",
  equity: "Owner's equity",
};
/** Assets and expenses grow with a debit; the rest with a credit. `hotel_balance` is an asset (the hotel owes the outlet when positive). */
export const LEDGER_DEBIT_NORMAL: Record<LedgerAccount, boolean> = {
  cash: true,
  bank: true,
  stock: true,
  sales: false,
  cost_of_sales: true,
  expenses: true,
  hotel_balance: true,
  payables: false,
  equity: false,
};

export type HotelLine = { code: HotelCode; debit: number; credit: number; /** Tag the line with the outlet. */ outlet: boolean; description?: string };
export type LedgerLine = { account: LedgerAccount; debit: number; credit: number };

const dr = (code: HotelCode, amount: number, outlet = false, description?: string): HotelLine => ({ code, debit: round2(amount), credit: 0, outlet, description });
const cr = (code: HotelCode, amount: number, outlet = false, description?: string): HotelLine => ({ code, debit: 0, credit: round2(amount), outlet, description });
const ldr = (account: LedgerAccount, amount: number): LedgerLine => ({ account, debit: round2(amount), credit: 0 });
const lcr = (account: LedgerAccount, amount: number): LedgerLine => ({ account, debit: 0, credit: round2(amount) });
const positive = <T extends { debit: number; credit: number }>(lines: T[]) => lines.filter((l) => l.debit > 0 || l.credit > 0);

/** The same entry with every line turned round (a void, a reversal). */
export const reverseLines = <T extends { debit: number; credit: number }>(lines: T[]): T[] => lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));

// --- events -------------------------------------------------------------------------------------------------

export type SaleFacts = { total: number; costTotal: number; cash: number; pos: number; transfer: number; room: number };

export function saleHotelLines(s: SaleFacts): HotelLine[] {
  return positive([
    dr(HOTEL_CODES.cash, s.cash),
    dr(HOTEL_CODES.pos, s.pos),
    dr(HOTEL_CODES.bank, s.transfer),
    // Night audit books the room charge as untagged revenue; move it onto the outlet's line.
    dr(HOTEL_CODES.roomRevenue, s.room, false, "Charged to a room: revenue moved to the outlet"),
    cr(HOTEL_CODES.roomRevenue, s.total, true),
    dr(HOTEL_CODES.costOfSales, s.costTotal, true),
    cr(HOTEL_CODES.inventory, s.costTotal, true),
  ]);
}

export function saleLedgerLines(s: SaleFacts): LedgerLine[] {
  return positive([ldr("cash", s.cash), ldr("bank", s.pos + s.transfer), ldr("hotel_balance", s.room), lcr("sales", s.total), ldr("cost_of_sales", s.costTotal), lcr("stock", s.costTotal)]);
}

/** Separate books, hotel side: the room charge is not hotel revenue; the hotel holds it for the outlet. */
export function saleRoomHotelLines(room: number): HotelLine[] {
  return positive([dr(HOTEL_CODES.roomRevenue, room, false, "Charged to a room for a separate-books outlet"), cr(HOTEL_CODES.dueToOutlets, room, true)]);
}

export const deliveryHotelLines = (value: number): HotelLine[] => positive([dr(HOTEL_CODES.inventory, value, true), cr(HOTEL_CODES.payable, value, true)]);
export const deliveryLedgerLines = (value: number): LedgerLine[] => positive([ldr("stock", value), lcr("payables", value)]);

/**
 * A delivery the hotel bought for the outlet (Phase 6). Procurement's vendor bill has already booked Dr 1400 / Cr AP
 * untagged, so this only moves that stock: onto the outlet's line (hotel books), or out of the hotel's stock into
 * "Due from Outlets" (separate books; the outlet now owes the hotel).
 */
export function hotelDeliveryHotelLines(value: number, books: "hotel" | "separate"): HotelLine[] {
  return books === "hotel"
    ? positive([dr(HOTEL_CODES.inventory, value, true), cr(HOTEL_CODES.inventory, value, false, "Moved to the outlet")])
    : positive([dr(HOTEL_CODES.dueFromOutlets, value, true), cr(HOTEL_CODES.inventory, value, false, "Bought for a separate-books outlet")]);
}
export const hotelDeliveryLedgerLines = (value: number): LedgerLine[] => positive([ldr("stock", value), lcr("hotel_balance", value)]);

export const openingHotelLines = (value: number): HotelLine[] => positive([dr(HOTEL_CODES.inventory, value, true), cr(HOTEL_CODES.equity, value, true)]);
export const openingLedgerLines = (value: number): LedgerLine[] => positive([ldr("stock", value), lcr("equity", value)]);

/** Waste and count differences: `value` is cost × quantity, negative for stock lost, positive for stock found. */
export function stockLossHotelLines(value: number): HotelLine[] {
  const v = round2(Math.abs(value));
  return value < 0 ? positive([dr(HOTEL_CODES.stockLoss, v, true), cr(HOTEL_CODES.inventory, v, true)]) : positive([dr(HOTEL_CODES.inventory, v, true), cr(HOTEL_CODES.stockLoss, v, true)]);
}
export function stockLossLedgerLines(value: number): LedgerLine[] {
  const v = round2(Math.abs(value));
  return value < 0 ? positive([ldr("expenses", v), lcr("stock", v)]) : positive([ldr("stock", v), lcr("expenses", v)]);
}

/** Shift cash over (+) or short (−), the same accounts F&B cash-up uses. */
export function shiftHotelLines(overShort: number): HotelLine[] {
  const v = round2(Math.abs(overShort));
  return overShort < 0 ? positive([dr(HOTEL_CODES.cashShort, v, true), cr(HOTEL_CODES.cash, v)]) : positive([dr(HOTEL_CODES.cash, v), cr(HOTEL_CODES.cashOver, v, true)]);
}
export function shiftLedgerLines(overShort: number): LedgerLine[] {
  const v = round2(Math.abs(overShort));
  return overShort < 0 ? positive([ldr("expenses", v), lcr("cash", v)]) : positive([ldr("cash", v), lcr("expenses", v)]);
}

// --- hotel balance ------------------------------------------------------------------------------------------

export const BALANCE_DIRECTIONS = ["hotel_owes_outlet", "outlet_owes_hotel", "hotel_paid_outlet", "outlet_paid_hotel"] as const;
export type BalanceDirection = (typeof BALANCE_DIRECTIONS)[number];
export const BALANCE_LABELS: Record<BalanceDirection, string> = {
  hotel_owes_outlet: "Charged to a room (hotel collects)",
  outlet_owes_hotel: "Hotel paid for the outlet",
  hotel_paid_outlet: "Hotel paid the outlet",
  outlet_paid_hotel: "Outlet paid the hotel",
};

export type BalanceEntry = { direction: BalanceDirection; amount: number; isReversal?: boolean };

/** Effect on what the hotel owes the outlet (positive) or the outlet owes the hotel (negative). */
export function netEffect(e: BalanceEntry): number {
  const sign = e.direction === "hotel_owes_outlet" || e.direction === "outlet_paid_hotel" ? 1 : -1;
  return round2(sign * e.amount * (e.isReversal ? -1 : 1));
}

export type BalanceTotals = { hotelOwesOutlet: number; outletOwesHotel: number; net: number };

/** Gross amounts each side still owes (settlements and reversals taken off) and the net of the two. */
export function balanceTotals(entries: BalanceEntry[]): BalanceTotals {
  let owesOutlet = 0;
  let owesHotel = 0;
  for (const e of entries) {
    const f = e.isReversal ? -1 : 1;
    if (e.direction === "hotel_owes_outlet") owesOutlet += f * e.amount;
    else if (e.direction === "hotel_paid_outlet") owesOutlet -= f * e.amount;
    else if (e.direction === "outlet_owes_hotel") owesHotel += f * e.amount;
    else owesHotel -= f * e.amount;
  }
  return { hotelOwesOutlet: round2(owesOutlet), outletOwesHotel: round2(owesHotel), net: round2(owesOutlet - owesHotel) };
}

/** Why a settlement can't be recorded, or null. A settlement only pays down what is really owed in that direction. */
export function settlementProblem(direction: BalanceDirection, amount: number, totals: BalanceTotals): string | null {
  if (!(amount > 0)) return "Enter an amount above zero.";
  if (direction === "hotel_paid_outlet" && amount > totals.hotelOwesOutlet + 0.001) return `The hotel owes this point of sale ${totals.hotelOwesOutlet.toFixed(2)}, so it can't pay more.`;
  if (direction === "outlet_paid_hotel" && amount > totals.outletOwesHotel + 0.001) return `This point of sale owes the hotel ${totals.outletOwesHotel.toFixed(2)}, so it can't pay more.`;
  return null;
}

/** Hotel journal lines for a balance entry that is not a sale: what the hotel books when it pays, or is paid. */
export function balanceHotelLines(direction: BalanceDirection, amount: number, method: "cash" | "bank" | null): HotelLine[] {
  const money = method === "cash" ? HOTEL_CODES.cash : HOTEL_CODES.bank;
  switch (direction) {
    case "hotel_paid_outlet":
      return positive([dr(HOTEL_CODES.dueToOutlets, amount, true), cr(money, amount)]);
    case "outlet_paid_hotel":
      return positive([dr(money, amount), cr(HOTEL_CODES.dueFromOutlets, amount, true)]);
    case "outlet_owes_hotel":
      return positive([dr(HOTEL_CODES.dueFromOutlets, amount, true), cr(HOTEL_CODES.payable, amount)]);
    default:
      return [];
  }
}

/** The outlet's own ledger for a balance entry. `what` says where a hotel-paid cost lands in the outlet's books. */
export function balanceLedgerLines(direction: BalanceDirection, amount: number, method: "cash" | "bank" | null, what: "stock" | "expenses" = "stock"): LedgerLine[] {
  const money: LedgerAccount = method === "cash" ? "cash" : "bank";
  switch (direction) {
    case "hotel_paid_outlet":
      return positive([ldr(money, amount), lcr("hotel_balance", amount)]);
    case "outlet_paid_hotel":
      return positive([ldr("hotel_balance", amount), lcr(money, amount)]);
    case "outlet_owes_hotel":
      return positive([ldr(what, amount), lcr("hotel_balance", amount)]);
    default:
      return [];
  }
}

export type LedgerBalances = Record<LedgerAccount, number>;

/** Balance of each account in its own normal direction, and whether the outlet's books are in balance. */
export function ledgerBalances(lines: { account: LedgerAccount; debit: number; credit: number }[]): LedgerBalances {
  const out = Object.fromEntries(LEDGER_ACCOUNTS.map((a) => [a, 0])) as LedgerBalances;
  for (const l of lines) out[l.account] = round2(out[l.account] + (LEDGER_DEBIT_NORMAL[l.account] ? l.debit - l.credit : l.credit - l.debit));
  return out;
}

/** Sales − cost of sales − expenses. */
export const ledgerProfit = (b: LedgerBalances) => round2(b.sales - b.cost_of_sales - b.expenses);

// --- inputs -------------------------------------------------------------------------------------------------

const Money = z.coerce.number().positive("Enter an amount above zero.").max(1_000_000_000).transform(round2);
const Note = z.string().trim().max(300).optional();

export const SettlementSchema = z.object({
  action: z.literal("settle"),
  direction: z.enum(["hotel_paid_outlet", "outlet_paid_hotel"]),
  amount: Money,
  method: z.enum(["cash", "bank"]),
  note: Note,
});

/** The hotel bought something for the outlet outside the system (Phase 6 will do this through Procurement). */
export const HotelPaidForSchema = z.object({
  action: z.literal("hotel_paid_for"),
  amount: Money,
  what: z.enum(["stock", "expenses"]),
  note: z.string().trim().min(2, "Say what the hotel paid for.").max(300),
});

export const LEDGER_MANUAL_KINDS = ["expense", "supplier_payment", "owner_in", "owner_out"] as const;
export const LEDGER_MANUAL_LABELS: Record<(typeof LEDGER_MANUAL_KINDS)[number], string> = {
  expense: "Expense paid",
  supplier_payment: "Supplier paid",
  owner_in: "Money put in by the owner",
  owner_out: "Money taken out by the owner",
};
export const ManualLedgerSchema = z.object({
  action: z.literal("ledger_entry"),
  kind: z.enum(LEDGER_MANUAL_KINDS),
  amount: Money,
  method: z.enum(["cash", "bank"]),
  memo: z.string().trim().min(2, "Say what it is for.").max(300),
});

export const BooksActionSchema = z.discriminatedUnion("action", [
  SettlementSchema,
  HotelPaidForSchema,
  ManualLedgerSchema,
  z.object({ action: z.literal("retry") }),
]);
export type BooksAction = z.infer<typeof BooksActionSchema>;

export function manualLedgerLines(kind: (typeof LEDGER_MANUAL_KINDS)[number], amount: number, method: "cash" | "bank"): LedgerLine[] {
  const money: LedgerAccount = method === "cash" ? "cash" : "bank";
  switch (kind) {
    case "expense":
      return [ldr("expenses", amount), lcr(money, amount)];
    case "supplier_payment":
      return [ldr("payables", amount), lcr(money, amount)];
    case "owner_in":
      return [ldr(money, amount), lcr("equity", amount)];
    default:
      return [ldr("equity", amount), lcr(money, amount)];
  }
}

export const sumLines = (lines: { debit: number; credit: number }[]) => ({
  debit: round2(lines.reduce((s, l) => s + l.debit, 0)),
  credit: round2(lines.reduce((s, l) => s + l.credit, 0)),
});
