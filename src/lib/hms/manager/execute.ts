import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { recordAudit } from "@/lib/hms/audit";
import type { CashierAuth } from "@/lib/hms/cashier/auth";
import { addShiftEvent } from "@/lib/hms/cashier/shifts";
import { createFixedAsset } from "@/lib/hms/fixed-assets";
import { postJournalEntry } from "@/lib/hms/journal-entries";
import { addBoughtPart } from "@/lib/hms/maintenance-parts";
import { createRecurring } from "@/lib/hms/recurring-entries";
import { createPaymentRun } from "@/lib/hms/vendor-bill-payments";
import { decidedAlertType, money, type HeldKind } from "@/lib/hms/manager/rules";
import { personName, type Spender } from "@/lib/hms/manager/spend";

/*
 * What happens when the manager decides. On approval the kept action is recorded exactly as it was asked for, in
 * the name of the person who asked, through the same functions the screens use (so closed months, balances and
 * stock are checked again now).
 */

type Row = { id: string; kind: HeldKind; title: string; department: string | null; amount: number; currency: string; payload: Record<string, unknown>; requested_by: string; requested_by_name: string | null };
/** `partial`: something was recorded before it stopped, so it must not be tried again. */
type Outcome = { error: string | null; partial?: boolean };

/* eslint-disable @typescript-eslint/no-explicit-any */
async function record(auth: Spender, row: Row): Promise<Outcome> {
  const service: SupabaseClient = auth.service;
  const tenantId = auth.tenant.id;
  const p = row.payload as any;
  const by = { tenantId, actorUserId: row.requested_by };
  switch (row.kind) {
    case "supplier_payment": {
      const r = await createPaymentRun(service, { ...p, tenantId, createdBy: row.requested_by });
      return r.ok ? { error: null } : { error: r.error, partial: r.paidBillIds.length > 0 };
    }
    case "maintenance_purchase":
      return addBoughtPart(service, tenantId, p.workOrderId, p.input, { userId: row.requested_by, name: row.requested_by_name });
    case "cash_journal": {
      // The request's own id, so approving twice can never post twice.
      const r = await postJournalEntry(service, { ...p, id: row.id, tenantId, createdBy: row.requested_by });
      return { error: r.ok ? null : r.error };
    }
    case "recurring_payment": {
      const r = await createRecurring(service, { ...p, ...by });
      return { error: r.ok ? null : r.error };
    }
    case "asset_purchase": {
      const r = await createFixedAsset(service, { ...p, ...by });
      return { error: r.ok ? null : r.error };
    }
    case "till_payout": {
      const who = { ...auth, user: { id: row.requested_by }, actor: { name: row.requested_by_name ?? "Cashier" } } as unknown as CashierAuth;
      const r = await addShiftEvent(who, { kind: "paid_out", amount: row.amount, reason: p.reason });
      if (r.ok) return { error: null };
      return { error: r.status === 409 ? `${row.requested_by_name ?? "The person who asked"} has no shift open, so there is no drawer to pay this from. Approve it when their shift is open.` : r.error };
    }
    case "payroll":
      // HR posts the pay run once this is approved: pay details stay with the people allowed to see them.
      return { error: null };
  }
}

export async function decideSpend(auth: Spender, id: string, approve: boolean, note: string | null): Promise<{ error: string | null; status?: number }> {
  const table = () => auth.service.schema("hotel").from("spend_requests");
  const name = await personName(auth.service, auth.tenant.id, auth.user.id);
  const decided = { decided_by: auth.user.id, decided_by_name: name, decided_at: new Date().toISOString(), decision_note: note };
  // Taking it out of "pending" first means two managers can't both record it.
  const { data, error } = await table()
    .update(approve ? { status: "processing", error: null } : { status: "rejected", error: null, ...decided })
    .eq("tenant_id", auth.tenant.id)
    .eq("id", id)
    .eq("status", "pending")
    .select("id, kind, title, department, amount, currency, payload, requested_by, requested_by_name")
    .maybeSingle();
  if (error) return { error: "Couldn't save your decision. Try again.", status: 500 };
  if (!data) return { error: "This has already been decided.", status: 409 };
  const row = { ...data, amount: Number(data.amount) || 0 } as Row;

  if (approve) {
    let out: Outcome;
    try {
      out = await record(auth, row);
    } catch (e) {
      console.error("[spend approve]", e);
      out = { error: "It stopped part-way. Check the records before asking for it again.", partial: true };
    }
    if (out.error && !out.partial) {
      await table().update({ status: "pending", error: out.error }).eq("id", id).eq("status", "processing");
      return { error: `Not recorded: ${out.error}`, status: 400 };
    }
    await table().update({ status: out.error ? "failed" : "approved", error: out.error, ...decided }).eq("id", id).eq("status", "processing");
    if (out.error) {
      await tellRequester(auth, row, `Needs checking: ${row.title}`, out.error);
      return { error: out.error, status: 400 };
    }
  }

  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: approve ? "spend_approved" : "spend_rejected", entityType: "spend_request", entityId: id, after: { kind: row.kind, title: row.title, amount: row.amount, askedBy: row.requested_by_name, note } });
  const next = row.kind === "payroll" ? " You can now post it to the books." : "";
  await tellRequester(
    auth,
    row,
    `${approve ? "Approved" : "Refused"}: ${money(row.amount, row.currency)}`,
    `${name} ${approve ? "approved" : "refused"} "${row.title}".${approve ? next : ""}${note ? ` Note: ${note}` : ""}`,
  );
  return { error: null };
}

const tellRequester = (auth: Spender, row: Row, title: string, body: string) =>
  sendAlert({
    tenantId: auth.tenant.id,
    type: decidedAlertType(row.department),
    title,
    body,
    severity: "info",
    entityType: "spend_request",
    entityId: row.id,
    toUserId: row.requested_by,
    onlyToUser: true,
  });

/** The person who asked takes it back before it is decided. */
export async function withdrawSpend(auth: Spender, id: string): Promise<{ error: string | null }> {
  const { data } = await auth.service
    .schema("hotel")
    .from("spend_requests")
    .update({ status: "cancelled", decided_at: new Date().toISOString() })
    .eq("tenant_id", auth.tenant.id)
    .eq("id", id)
    .eq("requested_by", auth.user.id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (!data) return { error: "This has already been decided." };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "spend_withdrawn", entityType: "spend_request", entityId: id });
  return { error: null };
}
