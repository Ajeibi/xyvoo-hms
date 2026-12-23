import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPayRun, type PayRun, type Payslip } from "@/lib/hms/hr/hr-payroll";
import { money } from "@/lib/hms/manager/rules";
import { holdForManager, isManager, latestRequestFor, loadManagerSettings, type Held, type Spender } from "@/lib/hms/manager/spend";

/*
 * Payroll always waits for the general manager. HR sends the draft pay run; the manager sees totals only, never
 * what one person earns; once approved HR posts it, and only if nothing in it has changed since.
 */

/** Changes whenever anyone's pay in the run changes, without saying what anyone earns. */
export function payRunMark(slips: readonly { employeeId: string; result: { gross: number; netPay: number } }[]): string {
  const lines = slips.map((s) => `${s.employeeId}:${s.result.gross.toFixed(2)}:${s.result.netPay.toFixed(2)}`).sort();
  return createHash("sha256").update(lines.join("|")).digest("hex");
}

export type PayrollStanding = { state: "ask" | "waiting" | "approved" | "changed" | "refused"; note: string | null };

function standingOf(last: Awaited<ReturnType<typeof latestRequestFor>>, mark: string): PayrollStanding {
  if (last?.status === "pending" || last?.status === "processing") return { state: "waiting", note: null };
  if (last?.status === "approved") return { state: last.payload.mark === mark ? "approved" : "changed", note: null };
  if (last?.status === "rejected") return { state: "refused", note: last.decisionNote };
  return { state: "ask", note: null };
}

/** Where a draft pay run stands with the manager, or null when no approval is needed (the manager, or before the update). */
export async function payrollStanding(service: SupabaseClient, tenantId: string, run: PayRun, slips: Payslip[], manager: boolean): Promise<PayrollStanding | null> {
  if (manager || !(await loadManagerSettings(service, tenantId)).ready) return null;
  return standingOf(await latestRequestFor(service, tenantId, "payroll", run.id), payRunMark(slips));
}

/** Sends the pay run to the manager, or returns null when it may be posted now. */
export async function payrollHold(auth: Spender, privateDb: SupabaseClient, runId: string): Promise<Held | null> {
  if (isManager(auth)) return null;
  const found = await getPayRun(privateDb, auth.tenant.id, runId);
  const t = found?.run.totals;
  // Not a draft, or nobody in it: approvePayRun refuses it with the reason.
  if (!found || found.run.status !== "draft" || !found.slips.length || !t) return null;
  const standing = await payrollStanding(auth.service, auth.tenant.id, found.run, found.slips, false);
  if (!standing || standing.state === "approved") return null;
  if (standing.state === "waiting") return { ok: false, error: "This pay run is already waiting for the general manager." };
  return holdForManager(auth, {
    kind: "payroll",
    title: `Payroll: ${found.run.label}`,
    amount: t.employerCost,
    detail: [
      { label: "People", value: String(t.people) },
      { label: "Gross pay", value: money(t.gross) },
      { label: "Net pay to staff", value: money(t.netPay) },
      { label: "Tax and pensions", value: money(Math.round((t.employerCost - t.netPay) * 100) / 100) },
      { label: "Period", value: `${found.run.periodStart} to ${found.run.periodEnd}` },
    ],
    payload: { runId, mark: payRunMark(found.slips) },
    subject: runId,
  });
}
