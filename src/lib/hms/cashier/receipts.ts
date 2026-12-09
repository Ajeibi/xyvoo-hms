import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAudit } from "@/lib/hms/audit";
import type { CashierAuth, Approver } from "@/lib/hms/cashier/auth";
import { getShiftById } from "@/lib/hms/cashier/shifts";

/*
 * Receipts for payments the cashier records. Numbers are sequential per hotel with no gaps (the database issues
 * them in one step with the receipt). A reprint is marked COPY and logged. Cancelling a receipt is a void: it needs
 * a manager's approval, keeps the original on the register, and takes the payment off the bill again.
 */

export type ReceiptRow = {
  id: string;
  receiptNo: string;
  receiptNumber: number;
  reservationId: string | null;
  folioTransactionId: string | null;
  shiftId: string | null;
  folioNumber: string | null;
  guestName: string | null;
  roomCode: string | null;
  summary: string | null;
  amount: number;
  tendered: number | null;
  changeGiven: number;
  method: string;
  reference: string | null;
  note: string | null;
  currency: string;
  hotelName: string | null;
  footer: string | null;
  cashierId: string | null;
  cashierName: string | null;
  issuedAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  voidApprovedByName: string | null;
  printCount: number;
};

const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export function mapReceipt(r: Record<string, unknown>): ReceiptRow {
  return {
    id: r.id as string,
    receiptNo: r.receipt_no as string,
    receiptNumber: n(r.receipt_number),
    reservationId: (r.reservation_id as string | null) ?? null,
    folioTransactionId: (r.folio_transaction_id as string | null) ?? null,
    shiftId: (r.shift_id as string | null) ?? null,
    folioNumber: (r.folio_number as string | null) ?? null,
    guestName: (r.guest_name as string | null) ?? null,
    roomCode: (r.room_code as string | null) ?? null,
    summary: (r.summary as string | null) ?? null,
    amount: n(r.amount),
    tendered: r.tendered == null ? null : n(r.tendered),
    changeGiven: n(r.change_given),
    method: r.method as string,
    reference: (r.reference as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    currency: (r.currency_code as string) ?? "NGN",
    hotelName: (r.hotel_name as string | null) ?? null,
    footer: (r.footer as string | null) ?? null,
    cashierId: (r.cashier_id as string | null) ?? null,
    cashierName: (r.cashier_name as string | null) ?? null,
    issuedAt: r.issued_at as string,
    voidedAt: (r.voided_at as string | null) ?? null,
    voidedByName: (r.voided_by_name as string | null) ?? null,
    voidReason: (r.void_reason as string | null) ?? null,
    voidApprovedByName: (r.void_approved_by_name as string | null) ?? null,
    printCount: n(r.print_count),
  };
}

export type IssueReceiptInput = {
  reservationId: string;
  folioTransactionId: string;
  shiftId: string | null;
  folioNumber: string | null;
  guestName: string;
  roomCode: string | null;
  summary: string;
  amount: number;
  tendered: number | null;
  changeGiven: number;
  method: string;
  reference: string | null;
  note: string | null;
  currency: string;
  hotelName: string;
  footer: string;
  prefix: string;
  /** A number a device printed offline (RC-D07-0045), already checked. Without it the register number is used. */
  receiptNo?: string | null;
  deviceId?: string | null;
  deviceCode?: string | null;
  /** When the money was really taken, for a receipt made offline. */
  takenOfflineAt?: string | null;
};

/** Issues the receipt for a payment. Asking again for the same payment returns the receipt it already has. */
export async function issueReceipt(auth: Pick<CashierAuth, "service" | "tenant" | "user" | "actor">, input: IssueReceiptInput): Promise<{ ok: true; receipt: ReceiptRow } | { ok: false; error: string }> {
  const existing = await auth.service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", auth.tenant.id).eq("folio_transaction_id", input.folioTransactionId).maybeSingle();
  if (existing.data) return { ok: true, receipt: mapReceipt(existing.data as Record<string, unknown>) };

  const { data, error } = await auth.service.schema("hotel").rpc("cashier_issue_receipt", {
    p_tenant: auth.tenant.id,
    p_prefix: input.prefix,
    p_row: {
      reservation_id: input.reservationId,
      folio_transaction_id: input.folioTransactionId,
      shift_id: input.shiftId,
      folio_number: input.folioNumber,
      guest_name: input.guestName,
      room_code: input.roomCode,
      summary: input.summary,
      amount: input.amount,
      tendered: input.tendered,
      change_given: input.changeGiven,
      method: input.method,
      reference: input.reference,
      note: input.note,
      currency_code: input.currency,
      hotel_name: input.hotelName,
      footer: input.footer,
      cashier_id: auth.user.id,
      cashier_name: auth.actor.name,
      ...(input.receiptNo ? { receipt_no: input.receiptNo } : {}),
      ...(input.deviceId ? { device_id: input.deviceId } : {}),
      ...(input.deviceCode ? { device_code: input.deviceCode } : {}),
      ...(input.takenOfflineAt ? { taken_offline_at: input.takenOfflineAt, issued_at: input.takenOfflineAt } : {}),
    },
  });
  if (error || !data) {
    if (error?.code === "23505") {
      const again = await auth.service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", auth.tenant.id).eq("folio_transaction_id", input.folioTransactionId).maybeSingle();
      if (again.data) return { ok: true, receipt: mapReceipt(again.data as Record<string, unknown>) };
    }
    return { ok: false, error: error?.message ?? "The receipt couldn't be issued." };
  }
  const receipt = mapReceipt(data as Record<string, unknown>);
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_receipt_issued", entityType: "cashier_receipt", entityId: receipt.id, after: { receiptNo: receipt.receiptNo, amount: receipt.amount, method: receipt.method } });
  return { ok: true, receipt };
}

export type ReceiptFilters = { q?: string; from?: string; to?: string; method?: string; status?: "all" | "valid" | "voided"; cashierId?: string | null; limit?: number };

export async function listReceipts(service: SupabaseClient, tenantId: string, f: ReceiptFilters = {}): Promise<ReceiptRow[]> {
  let q = service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", tenantId).order("receipt_number", { ascending: false }).limit(f.limit ?? 200);
  if (f.cashierId) q = q.eq("cashier_id", f.cashierId);
  if (f.method) q = q.eq("method", f.method);
  if (f.from) q = q.gte("issued_at", `${f.from}T00:00:00Z`);
  if (f.to) q = q.lt("issued_at", `${f.to}T23:59:59.999Z`);
  if (f.status === "voided") q = q.not("voided_at", "is", null);
  if (f.status === "valid") q = q.is("voided_at", null);
  const { data, error } = await q;
  if (error) return [];
  const rows = (data ?? []).map((r) => mapReceipt(r as Record<string, unknown>));
  const term = f.q?.trim().toLowerCase();
  return term ? rows.filter((r) => [r.receiptNo, r.guestName, r.roomCode, r.folioNumber, r.reference].some((v) => v?.toLowerCase().includes(term))) : rows;
}

export async function getReceipt(service: SupabaseClient, tenantId: string, id: string): Promise<ReceiptRow | null> {
  const { data } = await service.schema("hotel").from("cashier_receipts").select("*").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  return data ? mapReceipt(data as Record<string, unknown>) : null;
}

/** The first print of a fresh receipt is the original; every print after that is a logged COPY. */
export async function logPrint(auth: CashierAuth, receipt: ReceiptRow): Promise<{ isCopy: boolean; receipt: ReceiptRow }> {
  const isCopy = receipt.printCount > 0;
  await auth.service.schema("hotel").from("cashier_receipt_prints").insert({ tenant_id: auth.tenant.id, receipt_id: receipt.id, printed_by: auth.user.id, printed_by_name: auth.actor.name, is_copy: isCopy });
  await auth.service.schema("hotel").from("cashier_receipts").update({ print_count: receipt.printCount + 1 }).eq("id", receipt.id);
  if (isCopy) await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_receipt_reprinted", entityType: "cashier_receipt", entityId: receipt.id, after: { receiptNo: receipt.receiptNo, copyNumber: receipt.printCount } });
  return { isCopy, receipt: { ...receipt, printCount: receipt.printCount + 1 } };
}

/**
 * Cancels a receipt. The original stays on the register, marked void; the payment it recorded comes off the bill
 * (so the guest owes it again) and out of the drawer count. Only while the shift it belongs to is still open:
 * once a shift is closed it is locked, and a mistake is put right with a refund or an adjustment instead.
 */
export async function voidReceipt(auth: CashierAuth, id: string, reason: string, approver: Approver | null): Promise<{ ok: true; receipt: ReceiptRow } | { ok: false; error: string; status: number }> {
  if (!reason.trim()) return { ok: false, status: 400, error: "Say why the receipt is cancelled." };
  const receipt = await getReceipt(auth.service, auth.tenant.id, id);
  if (!receipt) return { ok: false, status: 404, error: "That receipt wasn't found." };
  if (receipt.voidedAt) return { ok: false, status: 409, error: "That receipt is already cancelled." };
  if (receipt.shiftId) {
    const shift = await getShiftById(auth.service, auth.tenant.id, receipt.shiftId);
    if (shift?.closed_at) return { ok: false, status: 409, error: "That shift is closed and locked. Record a refund, or ask a manager for an adjustment." };
  }
  const now = new Date().toISOString();
  if (receipt.folioTransactionId) {
    const { error } = await auth.service
      .schema("hotel")
      .from("folio_transactions")
      .update({ voided_at: now, voided_by: auth.user.id, void_reason: `Receipt ${receipt.receiptNo} cancelled: ${reason.trim()}` })
      .eq("tenant_id", auth.tenant.id)
      .eq("id", receipt.folioTransactionId)
      .is("voided_at", null);
    if (error) return { ok: false, status: 500, error: error.message };
  }
  const { data, error } = await auth.service
    .schema("hotel")
    .from("cashier_receipts")
    .update({
      voided_at: now,
      voided_by: auth.user.id,
      voided_by_name: auth.actor.name,
      void_reason: reason.trim().slice(0, 300),
      void_approved_by: approver?.userId ?? null,
      void_approved_by_name: approver?.name ?? auth.actor.name,
    })
    .eq("id", id)
    .is("voided_at", null)
    .select("*")
    .single();
  if (error || !data) return { ok: false, status: 500, error: error?.message ?? "Could not cancel the receipt." };
  await recordAudit(auth.service, {
    tenantId: auth.tenant.id,
    action: "cashier_receipt_voided",
    entityType: "cashier_receipt",
    entityId: id,
    after: { receiptNo: receipt.receiptNo, amount: receipt.amount, method: receipt.method, reason: reason.trim(), approvedBy: approver?.name ?? null },
  });
  return { ok: true, receipt: mapReceipt(data as Record<string, unknown>) };
}
