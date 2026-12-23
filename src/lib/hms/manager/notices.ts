import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { attributionOf } from "@/lib/hms/attribution";
import { money } from "@/lib/hms/manager/rules";
import { isManager, personName, type Spender } from "@/lib/hms/manager/spend";

/** Tells the manager about something already done at the desk with a PIN. Their own actions are not sent back to them. */
export async function tellManager(
  auth: Spender,
  n: { type: "refund_given" | "big_discount_given" | "charge_voided" | "tips_paid_out" | "stock_bought_direct" | "guest_left_owing"; what: string; amount: number; currency?: string; reason?: string | null; approvedBy?: string | null; entityType?: string; entityId?: string },
) {
  if (isManager(auth)) return;
  const approvedBy = n.approvedBy ?? attributionOf(auth.service)?.approver?.name;
  const name = await personName(auth.service as SupabaseClient, auth.tenant.id, auth.user.id);
  await sendAlert({
    tenantId: auth.tenant.id,
    type: n.type,
    title: `${n.what}: ${money(n.amount, n.currency)}`,
    body: [`Done by ${name}.`, approvedBy && approvedBy !== name ? `Approved by ${approvedBy}.` : "", n.reason?.trim() ? `Reason: ${n.reason.trim()}` : ""].filter(Boolean).join(" "),
    severity: "info",
    entityType: n.entityType,
    entityId: n.entityId,
  });
}
