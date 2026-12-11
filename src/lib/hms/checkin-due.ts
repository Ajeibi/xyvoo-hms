import type { SupabaseClient } from "@supabase/supabase-js";
import { checkinAmountDue, type CheckInAmountDue, type CheckInPaymentRules, type OfflineCheckInDue } from "@/lib/hms/checkin-payment-shared";

/*
 * What is due before check-in for a booking (CP-5), read from the database. Server only, but it reaches no
 * approvals code, so screens' loaders (arrival detail, the offline desk snapshot) may use it freely.
 */

/** Money taken at the desk for check-in is recorded as a deposit with this reference (or "Check-in: <ref>"). */
export const CHECKIN_PAYMENT_REFERENCE = "Check-in";

export type DueReservation = {
  id: string;
  confirmation_code?: string | null;
  nights?: number | null;
  total_room_charges?: number | string | null;
  pricing_snapshot?: unknown;
  settlement_method?: string | null;
};

export function stayTotalOf(r: Pick<DueReservation, "total_room_charges" | "pricing_snapshot">): number {
  const snap = (r.pricing_snapshot ?? {}) as { taxes?: { grandTotal?: number } };
  const grand = Number(snap.taxes?.grandTotal);
  if (Number.isFinite(grand) && grand > 0) return grand;
  return Math.max(0, Number(r.total_room_charges) || 0);
}

type DepositRow = { reservation_id?: string; amount: unknown; reference: unknown };

function splitDeposits(rows: DepositRow[]) {
  let booking = 0;
  let atCheckIn = 0;
  for (const d of rows) {
    const amount = Number(d.amount) || 0;
    if (String(d.reference ?? "").startsWith(CHECKIN_PAYMENT_REFERENCE)) atCheckIn += amount;
    else booking += amount;
  }
  return { booking, atCheckIn };
}

/** Deposits on the stay that weren't refunded, split into those paid when booking and those paid at check-in. */
export async function depositsPaidFor(service: SupabaseClient, tenantId: string, reservationId: string) {
  const { data } = await service
    .schema("hotel")
    .from("reservation_deposits")
    .select("amount,reference,status")
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .neq("status", "refunded");
  return splitDeposits((data ?? []) as DepositRow[]);
}

function dueFrom(rules: CheckInPaymentRules, r: DueReservation, paid: { booking: number; atCheckIn: number }): CheckInAmountDue {
  return checkinAmountDue(
    rules,
    { stayTotal: stayTotalOf(r), nights: Number(r.nights) || 1, companyBilled: r.settlement_method === "direct_bill" },
    paid.booking,
    paid.atCheckIn,
  );
}

export async function dueForReservation(
  service: SupabaseClient,
  tenantId: string,
  r: DueReservation,
  rules: CheckInPaymentRules,
): Promise<CheckInAmountDue> {
  if (rules.dueKind === "none") return { required: 0, paid: 0, short: 0, exempt: null };
  return dueFrom(rules, r, await depositsPaidFor(service, tenantId, r.id));
}

/** The same for many bookings at once (the offline desk's arrivals), in one deposits query. */
export async function dueForReservations(
  service: SupabaseClient,
  tenantId: string,
  rows: DueReservation[],
  rules: CheckInPaymentRules,
): Promise<Map<string, CheckInAmountDue>> {
  const out = new Map<string, CheckInAmountDue>();
  if (rules.dueKind === "none" || rows.length === 0) return out;
  const { data } = await service
    .schema("hotel")
    .from("reservation_deposits")
    .select("reservation_id,amount,reference,status")
    .eq("tenant_id", tenantId)
    .in("reservation_id", rows.map((r) => r.id))
    .neq("status", "refunded");
  const byStay = new Map<string, DepositRow[]>();
  for (const d of (data ?? []) as DepositRow[]) {
    const id = String(d.reservation_id);
    byStay.set(id, [...(byStay.get(id) ?? []), d]);
  }
  for (const r of rows) out.set(r.id, dueFrom(rules, r, splitDeposits(byStay.get(r.id) ?? [])));
  return out;
}

/** What the desk (online or offline) keeps for an arrival, so it can ask for the money before check-in. */
export function offlineDue(due: CheckInAmountDue, rules: CheckInPaymentRules): OfflineCheckInDue | null {
  if (rules.dueKind === "none") return null;
  return { ...due, reasonRequired: rules.overrideReasonRequired };
}
