import type { PaymentDisplayStatus } from "@/lib/hms/front-desk-board";

/** Bookings whose stay hasn't begun: money already in is a deposit, not something to hand back. */
const BEFORE_STAY = new Set(["pending", "confirmed"]);

export type BillBalance = {
  /** The figure to show, never negative: `label` says which way the money goes. */
  amount: number;
  /** "Still to pay", or what a minus balance really means. */
  label: "Still to pay" | "Owed to the guest" | "Paid in advance";
  /** The guest has paid more than the bill comes to. */
  inCredit: boolean;
};

/** A bill's balance in plain words, so an overpaid bill never reads as a minus amount "paid in full". */
export function billBalance(balance: number, stayStatus?: string | null): BillBalance {
  if (balance >= -0.005) return { amount: Math.max(0, balance), label: "Still to pay", inCredit: false };
  return {
    amount: -balance,
    label: stayStatus && BEFORE_STAY.has(stayStatus) ? "Paid in advance" : "Owed to the guest",
    inCredit: true,
  };
}

/** The payment status in words. An overpaid bill counts as "paid" everywhere else, but isn't merely "Paid in full". */
export function billStatusLabel(status: PaymentDisplayStatus, bill: BillBalance, labels: Record<PaymentDisplayStatus, string>): string {
  if (bill.inCredit && (status === "paid" || status === "unknown")) return bill.label === "Paid in advance" ? bill.label : "Overpaid";
  return labels[status] ?? status;
}
