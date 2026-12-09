import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAudit } from "@/lib/hms/audit";
import { getHotelTimeZone, hotelLocalDate } from "@/lib/hms/business-date";
import { parseDeviceReceiptNo, RECEIPT_SERIES, SERIES_BLOCK_SIZE } from "@/lib/hms/pwa/offline/receipt-series";

/*
 * Money taken with no connection (offline plan OF-6). The rules the front desk's payment, charge, discount and
 * void routes share once a queued action reaches the server:
 *   - device receipt numbers (RC-D07-0045): handed out in blocks while online, checked when they come back
 *   - "possible double entry": the same amount on the same bill within 10 minutes under another reference
 *   - late sales: money taken during a shift that was closed (or a cash-up sent) before it synced reopens the
 *     count with a "late sales" line for the head of department to confirm; the numbers already counted stay
 *   - a change to a bill after check-out is saved, and flagged as "balance after check-out"
 */

export const DOUBLE_ENTRY_WINDOW_MS = 10 * 60_000;

const sb = (service: SupabaseClient) => service.schema("hotel");
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------------------------------------------
// Device receipt numbers

export type ReceiptBlock = { deviceCode: string; start: number; end: number };

/** Hands this device its code (first time) and its next block of receipt numbers. */
export async function reserveReceiptBlock(service: SupabaseClient, tenantId: string, deviceId: string, size = SERIES_BLOCK_SIZE): Promise<{ ok: true; block: ReceiptBlock } | { ok: false; error: string }> {
  const { data, error } = await sb(service).rpc("device_series_block", { p_tenant: tenantId, p_device: deviceId, p_series: RECEIPT_SERIES, p_size: size });
  const row = (Array.isArray(data) ? data[0] : data) as { device_code?: string; block_start?: number; block_end?: number } | null;
  if (error || !row?.device_code) return { ok: false, error: error?.message ?? "No receipt numbers could be reserved." };
  return { ok: true, block: { deviceCode: row.device_code, start: Number(row.block_start), end: Number(row.block_end) } };
}

/**
 * Whether a number a device printed offline is really one it was given: the device's own code, and below the
 * next block the server would hand out. A number that fails is not used (the receipt gets a register number).
 */
export async function checkDeviceReceiptNo(service: SupabaseClient, tenantId: string, deviceId: string | null, receiptNo: string): Promise<{ ok: true; deviceCode: string } | { ok: false; reason: string }> {
  const parsed = parseDeviceReceiptNo(receiptNo);
  if (!parsed) return { ok: false, reason: "the receipt number isn't in the device format" };
  if (!deviceId) return { ok: false, reason: "the device wasn't named" };
  const { data } = await sb(service).from("device_number_series").select("device_code,next_block_start").eq("tenant_id", tenantId).eq("device_id", deviceId).eq("series", RECEIPT_SERIES).maybeSingle();
  const row = data as { device_code: string; next_block_start: number } | null;
  if (!row) return { ok: false, reason: "this device was never given receipt numbers" };
  if (row.device_code !== parsed.deviceCode) return { ok: false, reason: `the number belongs to device ${parsed.deviceCode}, not this one (${row.device_code})` };
  if (parsed.n >= Number(row.next_block_start)) return { ok: false, reason: "the number was never handed to this device" };
  const { data: used } = await sb(service).from("cashier_receipts").select("id").eq("tenant_id", tenantId).eq("receipt_no", receiptNo).maybeSingle();
  if (used) return { ok: false, reason: `receipt ${receiptNo} is already on the register` };
  return { ok: true, deviceCode: row.device_code };
}

// ---------------------------------------------------------------------------------------------------------------
// Possible double entry

export type PaymentLike = { id: string; amount: number; takenAt: string; clientRef: string | null; voided: boolean };

/** Pure: the payments that look like this one taken twice (same amount, within 10 minutes, another reference). */
export function doubleEntryMatches(mine: { amount: number; takenAt: Date; clientRef: string | null; id?: string }, others: PaymentLike[]): PaymentLike[] {
  const amount = round2(Math.abs(mine.amount));
  return others.filter(
    (p) =>
      !p.voided &&
      p.id !== mine.id &&
      round2(Math.abs(p.amount)) === amount &&
      (!mine.clientRef || p.clientRef !== mine.clientRef) &&
      Math.abs(new Date(p.takenAt).getTime() - mine.takenAt.getTime()) <= DOUBLE_ENTRY_WINDOW_MS,
  );
}

export async function findDoubleEntry(service: SupabaseClient, tenantId: string, reservationId: string, mine: { id: string; amount: number; takenAt: Date; clientRef: string | null }): Promise<PaymentLike[]> {
  const from = new Date(mine.takenAt.getTime() - DOUBLE_ENTRY_WINDOW_MS - 86_400_000).toISOString();
  const { data } = await sb(service)
    .from("folio_transactions")
    .select("id,amount,created_at,metadata,voided_at")
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .eq("kind", "payment")
    .gte("created_at", from)
    .limit(200);
  const others: PaymentLike[] = ((data ?? []) as { id: string; amount: number; created_at: string; metadata: Record<string, unknown> | null; voided_at: string | null }[]).map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    takenAt: (r.metadata?.taken_at as string | undefined) ?? r.created_at,
    clientRef: (r.metadata?.client_ref as string | undefined) ?? null,
    voided: Boolean(r.voided_at),
  }));
  return doubleEntryMatches(mine, others);
}

// ---------------------------------------------------------------------------------------------------------------
// The shift money belonged to, and late sales

export type ShiftAt = { id: string; opened_by: string; opened_at: string; closed_at: string | null };

/** The person's shift that was open at `at` (it may be closed now). */
export async function shiftAt(service: SupabaseClient, tenantId: string, userId: string, at: Date): Promise<ShiftAt | null> {
  const iso = at.toISOString();
  const { data } = await sb(service)
    .from("cash_float_sessions")
    .select("id,opened_by,opened_at,closed_at")
    .eq("tenant_id", tenantId)
    .eq("opened_by", userId)
    .lte("opened_at", iso)
    .or(`closed_at.is.null,closed_at.gte."${iso}"`)
    .order("opened_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as ShiftAt | null) ?? null;
}

export type LateSale = { lineId: string; amount: number; method: string; takenAt: string; syncedAt: string; byName: string | null; receiptNo: string | null; shiftId: string };

/**
 * Money that reached the server after its shift was closed. The shift keeps its counted figures and gains a
 * late sales line (flagged for review); the day's cash-up gains the same line. A cash-up waiting for review goes
 * back to the cashier; an accepted one stays accepted, with the line waiting for the head of department.
 * Returns the plain message for "Needs attention".
 */
export async function recordLateSale(service: SupabaseClient, tenantId: string, shift: ShiftAt, sale: Omit<LateSale, "shiftId">): Promise<string> {
  const { data: s } = await sb(service).from("cash_float_sessions").select("late_sales_amount,late_sales_count").eq("id", shift.id).maybeSingle();
  const prior = s as { late_sales_amount: number | null; late_sales_count: number | null } | null;
  await sb(service)
    .from("cash_float_sessions")
    .update({
      late_sales_amount: round2(Number(prior?.late_sales_amount ?? 0) + sale.amount),
      late_sales_count: Number(prior?.late_sales_count ?? 0) + 1,
      late_sales_at: sale.syncedAt,
      review_status: "flagged",
    })
    .eq("id", shift.id);

  const timeZone = await getHotelTimeZone(service, tenantId);
  const businessDate = hotelLocalDate(new Date(shift.opened_at), timeZone);
  const { data: c } = await sb(service).from("cashier_cashups").select("id,status,late_sales,late_sales_total").eq("tenant_id", tenantId).eq("business_date", businessDate).eq("cashier_id", shift.opened_by).maybeSingle();
  const cashup = c as { id: string; status: string; late_sales: LateSale[] | null; late_sales_total: number | null } | null;
  let where = "its shift (closed before it synced)";
  if (cashup) {
    const list = [...(cashup.late_sales ?? []).filter((l) => l.lineId !== sale.lineId), { ...sale, shiftId: shift.id }];
    const patch: Record<string, unknown> = {
      late_sales: list,
      late_sales_total: round2(list.reduce((t, l) => t + l.amount, 0)),
      late_sales_confirmed_at: null,
      late_sales_confirmed_by_name: null,
    };
    if (cashup.status === "submitted") {
      patch.status = "returned";
      patch.review_note = `Reopened: a late sale of ${sale.amount.toFixed(2)} synced after the cash-up was sent. Check it and send the cash-up again.`;
    }
    await sb(service).from("cashier_cashups").update(patch).eq("id", cashup.id);
    where = cashup.status === "accepted" ? `the accepted cash-up for ${businessDate}` : `the cash-up for ${businessDate}${cashup.status === "submitted" ? ", which went back to the cashier" : ""}`;
  }
  await recordAudit(service, { tenantId, action: "late_sale_recorded", entityType: "cash_float_session", entityId: shift.id, after: { ...sale, businessDate, cashupId: cashup?.id ?? null } });
  return `Taken offline during a shift that had closed by the time it synced: added as a late sale to ${where}, for the head of department to confirm.`;
}

/** The head of department confirms a cash-up's late sales line. */
export async function confirmLateSales(service: SupabaseClient, tenantId: string, cashupId: string, by: { name: string }): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data } = await sb(service).from("cashier_cashups").select("id,late_sales_total,late_sales_confirmed_at").eq("tenant_id", tenantId).eq("id", cashupId).maybeSingle();
  const row = data as { id: string; late_sales_total: number | null; late_sales_confirmed_at: string | null } | null;
  if (!row) return { ok: false, status: 404, error: "That cash-up wasn't found." };
  if (!(Number(row.late_sales_total) > 0)) return { ok: false, status: 400, error: "That cash-up has no late sales." };
  if (row.late_sales_confirmed_at) return { ok: true };
  const { error } = await sb(service).from("cashier_cashups").update({ late_sales_confirmed_at: new Date().toISOString(), late_sales_confirmed_by_name: by.name }).eq("id", cashupId);
  if (error) return { ok: false, status: 500, error: error.message };
  await recordAudit(service, { tenantId, action: "late_sales_confirmed", entityType: "cashier_cashup", entityId: cashupId, after: { total: Number(row.late_sales_total) } });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Bills after check-out

export const AFTER_CHECKOUT_STATUSES = ["checked_out"];

export function balanceAfterCheckoutMessage(what: string, folioNumber: string | null) {
  return `${what} was made offline on ${folioNumber ? `folio ${folioNumber}` : "a bill"} that was checked out before it synced. It is on the bill: the front desk or Accounts should settle the balance after check-out.`;
}
