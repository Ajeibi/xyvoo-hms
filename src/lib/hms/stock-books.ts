import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeAccountsDepartment } from "@/lib/hms/accounts-departments";
import { getHotelTimeZone, hotelLocalDate } from "@/lib/hms/business-date";
import { getAccountIdByCode } from "@/lib/hms/chart-of-accounts";
import { postJournalEntry } from "@/lib/hms/journal-entries";
import { STOCK_PAID_FROM, type StockPaidFrom } from "@/lib/hms/stock-paid-from";

/*
 * Keeps Inventory (1400) in the accounts in step with the store. Stock bought without a purchase order and
 * stock used up by recipes or housekeeping are booked here; requests, waste, counts, repairs and purchase
 * orders book their own.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

async function book(
  service: SupabaseClient,
  params: {
    tenantId: string;
    debit: { code: string; name: string };
    credit: { code: string; name: string };
    amount: number;
    department: string | null;
    memo: string;
    reference: string;
    createdBy: string;
  },
): Promise<{ error: string | null }> {
  const amount = round2(params.amount);
  if (!(amount > 0)) return { error: null };
  const [debitId, creditId, timeZone] = await Promise.all([
    getAccountIdByCode(service, params.tenantId, params.debit.code),
    getAccountIdByCode(service, params.tenantId, params.credit.code),
    getHotelTimeZone(service, params.tenantId),
  ]);
  if (!debitId || !creditId) return { error: `${params.debit.name} (${params.debit.code}) and ${params.credit.name} (${params.credit.code}) must be in your chart of accounts.` };
  const department = normalizeAccountsDepartment(params.department);
  const posted = await postJournalEntry(service, {
    tenantId: params.tenantId,
    entryDate: hotelLocalDate(new Date(), timeZone),
    memo: params.memo,
    reference: params.reference,
    createdBy: params.createdBy,
    lines: [
      { accountId: debitId, department, debit: amount, credit: 0 },
      { accountId: creditId, department, debit: 0, credit: amount },
    ],
  });
  return { error: posted.ok ? null : posted.error };
}

const INVENTORY = { code: "1400", name: "Inventory" };

/** Before any stock moves: the accounts this purchase needs, or why it can't be booked. */
export async function checkStockPurchaseAccounts(service: SupabaseClient, tenantId: string, paidFrom: StockPaidFrom): Promise<string | null> {
  const account = STOCK_PAID_FROM[paidFrom].account;
  if (!account) return null;
  const [inventoryId, creditId] = await Promise.all([getAccountIdByCode(service, tenantId, INVENTORY.code), getAccountIdByCode(service, tenantId, account.code)]);
  if (inventoryId && creditId) return null;
  return `Inventory (1400) and ${account.name} (${account.code}) must be in your chart of accounts first. If this delivery is already in your accounts, choose that instead.`;
}

/** Stock bought without a purchase order: Inventory goes up against what paid for it. */
export async function bookStockPurchase(
  service: SupabaseClient,
  params: { tenantId: string; paidFrom: StockPaidFrom; amount: number; receiptId: string; receiptNumber: string; supplierName: string | null; createdBy: string },
) {
  const account = STOCK_PAID_FROM[params.paidFrom].account;
  if (!account) return { error: null };
  return book(service, {
    ...params,
    debit: INVENTORY,
    credit: account,
    department: "Other",
    memo: `Stock received — ${params.receiptNumber}${params.supplierName ? ` from ${params.supplierName}` : ""}`,
    reference: params.receiptId,
  });
}

/** Stock used up in the course of work (a dish served, a room cleaned): Cost of Goods Sold against Inventory. */
export async function bookStockUsed(
  service: SupabaseClient,
  params: { tenantId: string; amount: number; department: string; memo: string; reference: string; createdBy: string },
) {
  return book(service, { ...params, debit: { code: "5000", name: "Cost of Goods Sold" }, credit: INVENTORY });
}
