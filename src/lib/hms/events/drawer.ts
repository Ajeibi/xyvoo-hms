import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Event money for the drawer count (kept on its own so the cashier code can use it without the rest of Events).
 * Both return nothing until the events migration has run.
 */

type Row = { direction: string; amount: number | string };
const abs = (v: number | string) => Math.abs(Number(v) || 0);

/** Cash an open shift took for events, less cash it gave back. Rejected and reversed payments don't count. */
export async function eventCashInSession(db: SupabaseClient, sessionId: string): Promise<number> {
  const { data, error } = await db.schema("hotel").from("event_payments").select("direction,amount").eq("cash_session_id", sessionId).eq("method", "cash").eq("status", "recorded").in("direction", ["in", "out"]);
  if (error) return 0;
  return ((data ?? []) as Row[]).reduce((s, p) => s + (p.direction === "in" ? abs(p.amount) : -abs(p.amount)), 0);
}

/** Event receipts written on a shift; a rejected or reversed payment's receipt counts as cancelled. */
export async function eventReceiptsInSession(db: SupabaseClient, sessionId: string): Promise<{ live: number; cancelled: number }> {
  const { data, error } = await db.schema("hotel").from("event_payments").select("status").eq("cash_session_id", sessionId).not("receipt_number", "is", null);
  if (error) return { live: 0, cancelled: 0 };
  const live = (data ?? []).filter((p) => p.status === "recorded").length;
  return { live, cancelled: (data ?? []).length - live };
}

/** Card machine or transfer money for events in a period, by one person when `userId` is given. */
export async function eventMoneyTaken(db: SupabaseClient, args: { tenantId: string; method: "pos" | "transfer"; userId?: string | null; from: string; until: string }): Promise<{ taken: number; givenBack: number }> {
  let q = db.schema("hotel").from("event_payments").select("direction,amount").eq("tenant_id", args.tenantId).eq("method", args.method).eq("status", "recorded").in("direction", ["in", "out"]).gte("recorded_at", args.from).lt("recorded_at", args.until);
  if (args.userId) q = q.eq("recorded_by", args.userId);
  const { data, error } = await q;
  if (error) return { taken: 0, givenBack: 0 };
  const rows = (data ?? []) as Row[];
  const total = (direction: string) => rows.filter((p) => p.direction === direction).reduce((s, p) => s + abs(p.amount), 0);
  return { taken: total("in"), givenBack: total("out") };
}
