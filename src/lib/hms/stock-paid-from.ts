/** How a delivery booked in without a purchase order was paid for, and the account that side goes to. */
export const STOCK_PAID_FROM = {
  owed: { label: "Not paid yet, we owe the supplier", account: { code: "2000", name: "Accounts Payable" } },
  cash: { label: "Paid in cash", account: { code: "1000", name: "Cash on Hand" } },
  bank: { label: "Paid from the bank", account: { code: "1010", name: "Bank Account" } },
  booked: { label: "Already in the accounts (don't book it again)", account: null },
} as const;

export type StockPaidFrom = keyof typeof STOCK_PAID_FROM;
export const STOCK_PAID_FROM_KEYS = Object.keys(STOCK_PAID_FROM) as [StockPaidFrom, ...StockPaidFrom[]];
