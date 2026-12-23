import type { SupabaseClient } from "@supabase/supabase-js";
import { expectedCashInFloat } from "@/lib/hms/folio-refunds";
import { liveExpectedCash, loadCashSession } from "@/lib/hms/fb-cashup";
import { SHIFT_DEPARTMENTS } from "@/lib/hms/shifts/departments";
import { shiftLabel, type DutyShift } from "@/lib/hms/shifts/duty";

/*
 * "Who's on now" (decision 12): everyone on shift, grouped by department, since when, and for a drawer or till the
 * cash it should be holding. Only managers get that figure: staff count blind.
 */

export type BoardPerson = DutyShift & { holds: "drawer" | "till" | "pos" | null; shouldHold: number | null };
export type BoardGroup = { department: string; label: string; people: BoardPerson[] };

const round2 = (v: number) => Math.round(v * 100) / 100;

async function posExpected(service: SupabaseClient, tenantId: string, tillId: string): Promise<number | null> {
  const [{ data: till }, { data: sales }] = await Promise.all([
    service.schema("hotel").from("outlet_shifts").select("opening_float, status").eq("tenant_id", tenantId).eq("id", tillId).maybeSingle(),
    service.schema("hotel").from("outlet_sales").select("status, outlet_sale_payments(method, amount)").eq("tenant_id", tenantId).eq("shift_id", tillId).limit(5000),
  ]);
  if (!till || till.status !== "open") return null;
  let cash = Number(till.opening_float) || 0;
  for (const s of sales ?? []) {
    if (s.status !== "completed") continue;
    for (const p of (s.outlet_sale_payments ?? []) as { method: string; amount: number }[]) if (p.method === "cash") cash += Number(p.amount) || 0;
  }
  return round2(cash);
}

/** Groups the open shifts by department, in the menu's order (points of sale last). */
export async function buildBoard(service: SupabaseClient, tenantId: string, open: DutyShift[], withMoney: boolean): Promise<BoardGroup[]> {
  const people: BoardPerson[] = await Promise.all(
    open.map(async (s) => {
      const holds: BoardPerson["holds"] = s.cashSessionId ? "drawer" : s.tillSessionId ? (s.department === "outlet" ? "pos" : "till") : null;
      let shouldHold: number | null = null;
      if (withMoney && holds) {
        try {
          if (holds === "drawer") {
            const { data } = await service.schema("hotel").from("cash_float_sessions").select("id, opening_balance, closed_at").eq("tenant_id", tenantId).eq("id", s.cashSessionId!).maybeSingle();
            if (data && !data.closed_at) shouldHold = round2(await expectedCashInFloat(service, { id: data.id as string, opening_balance: data.opening_balance as number }));
          } else if (holds === "till") {
            const session = await loadCashSession(service, tenantId, s.tillSessionId!);
            if (session && session.status === "open") shouldHold = round2(await liveExpectedCash(service, tenantId, session));
          } else {
            shouldHold = await posExpected(service, tenantId, s.tillSessionId!);
          }
        } catch {
          shouldHold = null;
        }
      }
      return { ...s, holds, shouldHold };
    }),
  );
  const order: string[] = [...SHIFT_DEPARTMENTS.map((d) => d.key), "outlet"];
  const groups = new Map<string, BoardPerson[]>();
  for (const p of people) groups.set(p.department, [...(groups.get(p.department) ?? []), p]);
  return [...groups.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([department, list]) => ({ department, label: shiftLabel(department), people: list.sort((a, b) => a.startedAt.localeCompare(b.startedAt)) }));
}
