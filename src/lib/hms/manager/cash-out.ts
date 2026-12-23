import type { SupabaseClient } from "@supabase/supabase-js";
import { cashLeaving, money, type DetailRow } from "@/lib/hms/manager/rules";

/** How much an entry takes out of the hotel's cash and bank accounts, and its lines in words for the manager. */
export async function cashOut(service: SupabaseClient, tenantId: string, lines: readonly { accountId: string; debit: number; credit: number }[]): Promise<{ amount: number; detail: DetailRow[] }> {
  const { data, error } = await service
    .schema("hotel")
    .from("chart_of_accounts")
    .select("id, name, is_cash_equivalent")
    .eq("tenant_id", tenantId)
    .in("id", [...new Set(lines.map((l) => l.accountId))]);
  if (error) throw new Error(error.message);
  const accounts = new Map((data ?? []).map((a) => [a.id as string, a]));
  return {
    amount: cashLeaving(lines, new Set((data ?? []).filter((a) => a.is_cash_equivalent).map((a) => a.id as string))),
    detail: lines.map((l) => ({
      label: `${l.credit > 0 ? "Out of" : "To"} ${(accounts.get(l.accountId)?.name as string | undefined) ?? "an account"}`,
      value: money(l.credit > 0 ? l.credit : l.debit),
    })),
  };
}
