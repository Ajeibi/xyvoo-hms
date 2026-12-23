/*
 * What the general manager must approve before money is spent. Pure rules, shared by the server and the screens.
 * An owner counts as the general manager; their own spending is not held.
 */

/** Spending held in hotel.spend_requests until it is approved. */
export const HELD_KINDS = ["supplier_payment", "maintenance_purchase", "cash_journal", "recurring_payment", "asset_purchase", "till_payout", "payroll"] as const;
export type HeldKind = (typeof HELD_KINDS)[number];

/** Purchase orders and supplier bills already wait as "pending approval" on their own records. */
export type SpendKind = HeldKind | "purchase_order" | "vendor_bill";

export const SPEND_LABEL: Record<SpendKind, string> = {
  purchase_order: "Purchase order",
  vendor_bill: "Supplier bill",
  supplier_payment: "Payment to a supplier",
  maintenance_purchase: "Maintenance purchase",
  cash_journal: "Money out of cash or bank",
  recurring_payment: "Repeating payment",
  asset_purchase: "Asset purchase",
  till_payout: "Cash paid out of a drawer",
  payroll: "Payroll",
};

/** Kinds the manager can let through up to an amount. Payroll and repeating payments always wait. */
export const LIMIT_KINDS = ["purchase_order", "vendor_bill", "supplier_payment", "maintenance_purchase", "asset_purchase", "till_payout", "cash_journal"] as const satisfies readonly SpendKind[];
export type LimitKind = (typeof LIMIT_KINDS)[number];
export type SpendLimits = Partial<Record<LimitKind, number>>;

export const DEFAULT_REPORT_HOUR = 22;

/** Saved limits, cleaned: anything missing or not a plain amount means "always ask". */
export function cleanLimits(raw: unknown): SpendLimits {
  const out: SpendLimits = {};
  if (!raw || typeof raw !== "object") return out;
  for (const kind of LIMIT_KINDS) {
    const v = Number((raw as Record<string, unknown>)[kind]);
    if (Number.isFinite(v) && v > 0) out[kind] = v;
  }
  return out;
}

/** Whether this spending has to wait. An amount equal to the limit may go through. */
export function overLimit(kind: SpendKind, amount: number, limits: SpendLimits): boolean {
  if (kind === "payroll" || kind === "recurring_payment") return true;
  return amount > (limits[kind] ?? 0) + 0.005;
}

/** How much an entry takes out of the hotel's cash and bank accounts. Moving money between them is 0. */
export function cashLeaving(lines: readonly { accountId: string; debit: number; credit: number }[], cashAccountIds: ReadonlySet<string>): number {
  const net = lines.filter((l) => cashAccountIds.has(l.accountId)).reduce((s, l) => s + (Number(l.credit) || 0) - (Number(l.debit) || 0), 0);
  return net > 0.005 ? Math.round(net * 100) / 100 : 0;
}

/** The alert type for "your request was decided", filed where the person who asked can see it. */
export function decidedAlertType(department: string | null | undefined): string {
  if (department === "Maintenance") return "spend_decided_maintenance";
  if (department === "HR Manager") return "spend_decided_hr";
  if (department === "Front Desk") return "spend_decided_front_desk";
  return "spend_decided_money";
}

/** Alerts that only tell the manager something, listed under "For your information". */
export const NOTICE_TYPES = [
  "refund_given",
  "big_discount_given",
  "charge_voided",
  "tips_paid_out",
  "stock_bought_direct",
  "guest_left_owing",
  "hr_leave_request",
  "hr_leave_decided",
  "hr_shift_swap",
  "cashier_variance_flagged",
  "budget_threshold_reached",
] as const;

export type SpendStatus = "pending" | "processing" | "approved" | "rejected" | "cancelled" | "failed";
export const STATUS_LABEL: Record<SpendStatus, string> = {
  pending: "Waiting",
  processing: "Being recorded",
  approved: "Approved",
  rejected: "Refused",
  cancelled: "Withdrawn",
  failed: "Needs checking",
};

export type DetailRow = { label: string; value: string };

/** What the browser gets: everything but the stored action. */
export type SpendRequest = {
  id: string;
  kind: HeldKind;
  title: string;
  department: string | null;
  amount: number;
  currency: string;
  detail: DetailRow[];
  status: SpendStatus;
  error: string | null;
  requestedBy: string;
  requestedByName: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
};

export function money(amount: number, currency = "NGN"): string {
  const text = amount.toLocaleString("en-NG", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 });
  return currency === "NGN" ? `₦${text}` : `${currency} ${text}`;
}
