import type { SupabaseClient } from "@supabase/supabase-js";
import { computeFolioBalance, computeLegBalance, mapFolioLineRow, stayLinePart, type FolioLineRow } from "@/lib/hms/folio";
import { addDaysToDate, daysBetweenDates } from "@/lib/hms/business-date";

/*
 * The folios a cashier settles, and the restricted view of one. The cashier sees what is owed and what has been
 * paid: guest name, room, charges, taxes, deposits, payments and balance. Never the guest's profile, ID, contact
 * details, or anyone else's balance: the queries below select only those fields.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

export type SettleBucket = "departing_today" | "owing" | "part_paid" | "city_ledger";
export const BUCKET_LABEL: Record<SettleBucket, string> = {
  departing_today: "Departing today",
  owing: "Checked out, owes",
  part_paid: "Part paid",
  city_ledger: "On account (city ledger)",
};

export type SettleRow = {
  reservationId: string;
  folioNumber: string | null;
  confirmationCode: string;
  room: string | null;
  guestName: string;
  status: string;
  departureDate: string;
  /** What the guest still owes at the desk. */
  balance: number;
  /** What is billed to a company or account instead. */
  onAccount: number;
  paid: number;
  ageDays: number;
  bucket: SettleBucket;
  methods: string[];
};

type StayRow = {
  id: string;
  confirmation_code: string;
  folio_number: string | null;
  status: string;
  arrival_at: string;
  departure_at: string;
  bill_to_account: string | null;
  room_units: { room_code: string | null } | { room_code: string | null }[] | null;
  reservation_guests: { is_primary: boolean | null; guests: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null }[] | null;
};

const STAY_SELECT = "id,confirmation_code,folio_number,status,arrival_at,departure_at,bill_to_account,room_units!room_unit_id(room_code),reservation_guests(is_primary,guests(first_name,last_name))";

export function guestNameOf(links: StayRow["reservation_guests"]): string {
  const list = links ?? [];
  const link = list.find((l) => l.is_primary) ?? list[0];
  const g = one(link?.guests);
  return [g?.first_name, g?.last_name].filter(Boolean).join(" ").trim() || "Guest";
}

async function linesFor(service: SupabaseClient, tenantId: string, ids: string[]): Promise<Map<string, FolioLineRow[]>> {
  const by = new Map<string, FolioLineRow[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await service.schema("hotel").from("folio_transactions").select("*").eq("tenant_id", tenantId).in("reservation_id", ids.slice(i, i + 100));
    for (const r of data ?? []) {
      const l = mapFolioLineRow(r as Record<string, unknown>);
      by.set(l.reservation_id, [...(by.get(l.reservation_id) ?? []), l]);
    }
  }
  return by;
}

export type SettleFilters = {
  q?: string;
  bucket?: SettleBucket | "all";
  /** Departure date range. */
  from?: string;
  to?: string;
  minAmount?: number;
  maxAmount?: number;
  method?: string;
};

export function classify(stay: Pick<StayRow, "status" | "departure_at" | "bill_to_account">, guestBalance: number, onAccount: number, paid: number, businessDate: string): SettleBucket | null {
  const departs = stay.departure_at.slice(0, 10);
  if (guestBalance > 0.005) {
    if (stay.status === "checked_in" && departs <= businessDate) return "departing_today";
    if (stay.status === "checked_out") return "owing";
    if (stay.status === "checked_in" && paid > 0.005) return "part_paid";
  }
  if (onAccount > 0.005 || (stay.bill_to_account && guestBalance > 0.005)) return "city_ledger";
  return null;
}

export async function listSettleable(service: SupabaseClient, tenantId: string, businessDate: string, filters: SettleFilters = {}): Promise<SettleRow[]> {
  const since = `${addDaysToDate(businessDate, -45)}T00:00:00Z`;
  const [inHouse, left] = await Promise.all([
    service.schema("hotel").from("reservations").select(STAY_SELECT).eq("tenant_id", tenantId).eq("status", "checked_in").order("departure_at", { ascending: true }).limit(400),
    service.schema("hotel").from("reservations").select(STAY_SELECT).eq("tenant_id", tenantId).eq("status", "checked_out").gte("departure_at", since).order("departure_at", { ascending: false }).limit(400),
  ]);
  const stays = [...((inHouse.data ?? []) as unknown as StayRow[]), ...((left.data ?? []) as unknown as StayRow[])];
  const byStay = await linesFor(service, tenantId, stays.map((s) => s.id));
  const q = filters.q?.trim().toLowerCase();

  const rows: SettleRow[] = [];
  for (const s of stays) {
    const lines = byStay.get(s.id) ?? [];
    if (lines.length === 0) continue;
    const guestBalance = round2(computeLegBalance(lines, "guest"));
    const onAccount = round2(lines.filter((l) => !l.voided_at && l.split_leg !== "guest").reduce((sum, l) => sum + l.amount, 0));
    const live = lines.filter((l) => !l.voided_at);
    const paid = round2(live.filter((l) => l.kind === "payment").reduce((sum, l) => sum + Math.abs(l.amount), 0));
    const bucket = classify(s, guestBalance, onAccount, paid, businessDate);
    if (!bucket) continue;
    const room = one(s.room_units)?.room_code ?? null;
    const row: SettleRow = {
      reservationId: s.id,
      folioNumber: s.folio_number,
      confirmationCode: s.confirmation_code,
      room,
      guestName: guestNameOf(s.reservation_guests),
      status: s.status,
      departureDate: s.departure_at.slice(0, 10),
      balance: guestBalance,
      onAccount,
      paid,
      ageDays: Math.max(0, daysBetweenDates(s.status === "checked_out" ? s.departure_at.slice(0, 10) : s.arrival_at.slice(0, 10), businessDate)),
      bucket,
      methods: [...new Set(live.filter((l) => l.kind === "payment").map((l) => l.method))],
    };
    if (filters.bucket && filters.bucket !== "all" && row.bucket !== filters.bucket) continue;
    if (filters.from && row.departureDate < filters.from) continue;
    if (filters.to && row.departureDate > filters.to) continue;
    const amount = Math.max(row.balance, row.onAccount);
    if (filters.minAmount != null && amount < filters.minAmount) continue;
    if (filters.maxAmount != null && amount > filters.maxAmount) continue;
    if (filters.method && !row.methods.includes(filters.method)) continue;
    if (q && ![row.room, row.guestName, row.folioNumber, row.confirmationCode].some((v) => v?.toLowerCase().includes(q))) continue;
    rows.push(row);
  }
  const order: Record<SettleBucket, number> = { departing_today: 0, owing: 1, part_paid: 2, city_ledger: 3 };
  return rows.sort((a, b) => order[a.bucket] - order[b.bucket] || b.balance - a.balance).slice(0, 300);
}

/** Counts per bucket for the home screen, over the same rows. */
export function countBuckets(rows: SettleRow[]): Record<SettleBucket, { count: number; amount: number }> {
  const out = { departing_today: { count: 0, amount: 0 }, owing: { count: 0, amount: 0 }, part_paid: { count: 0, amount: 0 }, city_ledger: { count: 0, amount: 0 } };
  for (const r of rows) {
    out[r.bucket].count += 1;
    out[r.bucket].amount = round2(out[r.bucket].amount + (r.bucket === "city_ledger" ? r.onAccount : r.balance));
  }
  return out;
}

export type CashierFolioLine = {
  id: string;
  group: "charge" | "tax" | "deposit" | "payment" | "refund" | "discount";
  description: string;
  amount: number;
  method: string | null;
  reference: string | null;
  createdAt: string;
  voided: boolean;
};

export type CashierFolio = {
  reservationId: string;
  folioNumber: string | null;
  confirmationCode: string;
  room: string | null;
  guestName: string;
  status: string;
  arrival: string;
  departure: string;
  lines: CashierFolioLine[];
  totals: { charges: number; taxes: number; deposits: number; payments: number; refunds: number; discounts: number };
  /** What the guest owes at the desk now (negative: overpaid). */
  balance: number;
  onAccount: number;
  /** Why a payment can't be recorded, when it can't. */
  blocked: string | null;
};

const TAX_PARTS = new Set(["vat", "state_levy", "stamp_levy"]);

export function groupLine(l: FolioLineRow): CashierFolioLine["group"] {
  if (l.kind === "payment") return l.method === "deposit" || l.metadata?.deposit === true ? "deposit" : "payment";
  if (l.kind === "refund") return "refund";
  if (l.kind === "discount") return "discount";
  if (l.kind === "charge" && l.department === "rooms" && TAX_PARTS.has(stayLinePart(l))) return "tax";
  return "charge";
}

export async function loadCashierFolio(service: SupabaseClient, tenantId: string, reservationId: string): Promise<CashierFolio | null> {
  const { data } = await service.schema("hotel").from("reservations").select(STAY_SELECT).eq("tenant_id", tenantId).eq("id", reservationId).maybeSingle();
  if (!data) return null;
  const s = data as unknown as StayRow;
  const lines = (await linesFor(service, tenantId, [s.id])).get(s.id) ?? [];
  const live = lines.filter((l) => !l.voided_at);
  const sum = (g: CashierFolioLine["group"]) => round2(live.filter((l) => groupLine(l) === g).reduce((t, l) => t + Math.abs(l.amount), 0));
  const guestBalance = round2(computeLegBalance(lines, "guest"));
  const fb = computeFolioBalance(lines);
  let blocked: string | null = null;
  if (s.status !== "checked_in" && s.status !== "checked_out") blocked = `This booking is ${s.status.replace(/_/g, " ")}, so there is no bill to settle.`;
  else if (guestBalance <= 0.005 && fb.balance <= 0.005) blocked = "This bill is settled. Nothing is owed.";
  return {
    reservationId: s.id,
    folioNumber: s.folio_number,
    confirmationCode: s.confirmation_code,
    room: one(s.room_units)?.room_code ?? null,
    guestName: guestNameOf(s.reservation_guests),
    status: s.status,
    arrival: s.arrival_at.slice(0, 10),
    departure: s.departure_at.slice(0, 10),
    lines: lines.map((l) => ({
      id: l.id,
      group: groupLine(l),
      description: l.description ?? (l.kind === "payment" ? "Payment" : "Line"),
      amount: l.amount,
      method: l.kind === "payment" || l.kind === "refund" ? l.method : null,
      reference: l.reference && !/^(extra_night|discount|early_checkout)/.test(l.reference) ? l.reference : null,
      createdAt: l.created_at,
      voided: Boolean(l.voided_at),
    })),
    totals: { charges: sum("charge"), taxes: sum("tax"), deposits: sum("deposit"), payments: sum("payment"), refunds: sum("refund"), discounts: sum("discount") },
    balance: guestBalance,
    onAccount: round2(live.filter((l) => l.split_leg !== "guest").reduce((t, l) => t + l.amount, 0)),
    blocked,
  };
}
