import type { SupabaseClient } from "@supabase/supabase-js";
import { computeFolioBalance, mapFolioLineRow } from "@/lib/hms/folio";
import { queueableMetaSchema } from "@/lib/hms/pwa/queueable";
import { loadCheckInContext, missingRequired } from "@/lib/hms/checkin-rules";
import { dueForReservations, offlineDue } from "@/lib/hms/checkin-due";
import { sanitizeSnapshot, type ReceptionRoom, type ReceptionSnapshot, type ReceptionStay } from "@/lib/hms/pwa/offline/reception-actions";

/*
 * Server side of Reception offline (plan sections 7 and 8).
 * 1. The saved copy: arrivals, departures, in-house and the room board, cut down to what the desk needs.
 *    It is built from its own lean queries, not from the front desk board, so ID numbers, email, birth dates,
 *    payment methods and folio lines are never selected in the first place.
 * 2. The contract for the three queueable actions (guest/housekeeping request, guest note, room note).
 * (Check-in, check-out, room assignment and payments became queueable later, OF-6/OF-7.) Never queueable: refunds.
 */

/** Actions older than this are refused (hours). A shift is 8 hours, so half a day is the limit. */
export const RC_MAX_ACTION_AGE_HOURS = 12;

export const rcMetaSchema = queueableMetaSchema;

const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const dayRange = (ref: Date) => {
  const start = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()));
  const next = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate() + 1));
  return { start: start.toISOString(), next: next.toISOString() };
};

type GuestLite = {
  id: string;
  title: string | null;
  first_name: string;
  last_name: string;
  phone: string | null;
  // Read on the server only to work out which details are missing. Never put on the device.
  email?: string | null;
  address?: string | null;
  nationality?: string | null;
  id_type?: string | null;
  id_number?: string | null;
  id_expiry_date?: string | null;
};
type ResRow = {
  id: string;
  confirmation_code: string;
  status: "confirmed" | "checked_in";
  arrival_at: string;
  departure_at: string;
  room_unit_id: string | null;
  room_type_code: string;
  vip_flag: boolean | null;
  nights?: number | null;
  total_room_charges?: number | string | null;
  pricing_snapshot?: unknown;
  settlement_method?: string | null;
  reservation_guests?: { is_primary: boolean; guests: GuestLite | GuestLite[] | null }[] | null;
  folio_transactions?: Record<string, unknown>[] | null;
};

const displayName = (g: GuestLite) => `${g.title?.trim() ? `${g.title.trim()} ` : ""}${g.first_name} ${g.last_name}`.trim();

function primaryGuest(r: ResRow): GuestLite | null {
  const links = r.reservation_guests ?? [];
  const pick = links.find((l) => l.is_primary) ?? links[0];
  const g = pick?.guests;
  return (Array.isArray(g) ? g[0] : g) ?? null;
}

/** What the guest owed, from the active folio lines. null when nothing has been billed. */
export function balanceOwedFrom(lines: Record<string, unknown>[] | null | undefined): number | null {
  if (!lines || lines.length === 0) return null;
  const { balance } = computeFolioBalance(lines.map(mapFolioLineRow));
  return Math.max(0, Math.round(balance * 100) / 100);
}

export async function buildReceptionSnapshot(
  service: SupabaseClient,
  params: { tenantId: string; slug: string; currency: string; roomTypeNames: Map<string, string>; now?: Date },
): Promise<ReceptionSnapshot> {
  const now = params.now ?? new Date();
  const { start, next } = dayRange(now);

  const guestCols = "id,title,first_name,last_name,phone,email,address,nationality,id_type,id_number,id_expiry_date";
  const [roomsRes, resRes, checkIn] = await Promise.all([
    service.schema("hotel").from("room_units").select("id,room_code,floor,room_type_code,status").eq("tenant_id", params.tenantId).order("room_code"),
    service
      .schema("hotel")
      .from("reservations")
      .select(
        `id,confirmation_code,status,arrival_at,departure_at,room_unit_id,room_type_code,vip_flag,nights,total_room_charges,pricing_snapshot,settlement_method,reservation_guests(is_primary,guests(${guestCols})),folio_transactions!folio_transactions_reservation_id_fkey(id,amount,kind,status,voided_at)`,
      )
      .eq("tenant_id", params.tenantId)
      // In-house, plus today's expected arrivals. Nothing older or further ahead goes on the device.
      .or(`status.eq.checked_in,and(status.eq.confirmed,arrival_at.gte.${start},arrival_at.lt.${next})`),
    loadCheckInContext(service, params.tenantId),
  ]);
  if (roomsRes.error) throw new Error("Could not load rooms.");
  if (resRes.error) throw new Error("Could not load stays.");

  const units = (roomsRes.data ?? []) as { id: string; room_code: string; floor: number; room_type_code: string; status: string }[];
  const rows = (resRes.data ?? []) as unknown as ResRow[];
  const roomById = new Map(units.map((u) => [u.id, u]));

  // A stay with no embedded guest link falls back to a direct lookup, so no one shows up as "Guest".
  const missing = rows.filter((r) => !primaryGuest(r)).map((r) => r.id);
  const fallback = new Map<string, GuestLite>();
  if (missing.length) {
    const { data: links } = await service.schema("hotel").from("reservation_guests").select("reservation_id,guest_id,is_primary").in("reservation_id", missing);
    const ids = [...new Set(((links ?? []) as { guest_id: string }[]).map((l) => l.guest_id))];
    if (ids.length) {
      const { data: gs } = await service.schema("hotel").from("guests").select(guestCols).eq("tenant_id", params.tenantId).in("id", ids);
      const byId = new Map(((gs ?? []) as GuestLite[]).map((g) => [g.id, g]));
      for (const l of (links ?? []) as { reservation_id: string; guest_id: string; is_primary: boolean }[]) {
        const g = byId.get(l.guest_id);
        if (g && (l.is_primary || !fallback.has(l.reservation_id))) fallback.set(l.reservation_id, g);
      }
    }
  }

  // What is due before check-in (CP-5), amounts only, so the desk can ask for it with no connection.
  const dues = await dueForReservations(service, params.tenantId, rows.filter((r) => r.status === "confirmed"), checkIn.payment);

  const stays: ReceptionStay[] = rows.map((r) => {
    const dueNow = dues.get(r.id);
    const checkInDue = dueNow ? offlineDue(dueNow, checkIn.payment) : null;
    const g = primaryGuest(r) ?? fallback.get(r.id) ?? null;
    const unit = r.room_unit_id ? roomById.get(r.room_unit_id) : undefined;
    return {
      reservationId: r.id,
      guestId: g?.id ?? null,
      confirmationCode: r.confirmation_code,
      guestName: g ? displayName(g) : "Guest not linked",
      phone: g?.phone?.trim() || "",
      roomCode: unit?.room_code ?? null,
      roomType: params.roomTypeNames.get(r.room_type_code) ?? r.room_type_code ?? null,
      arrivalAt: r.arrival_at,
      departureAt: r.departure_at,
      status: r.status,
      isVip: Boolean(r.vip_flag),
      balanceOwed: balanceOwedFrom(r.folio_transactions),
      // Only the names of the details the hotel needs that the booking lacks, never the details themselves.
      ...(r.status === "confirmed"
        ? {
            missingDetails: missingRequired(
              checkIn.rules,
              {
                phone: g?.phone,
                email: g?.email,
                address: g?.address,
                nationality: g?.nationality,
                idType: g?.id_type,
                idNumber: g?.id_number,
                idExpiryDate: g?.id_expiry_date,
              },
              { hotelCountry: checkIn.hotelCountry, channel: "desk" },
            ),
            ...(checkInDue ? { checkInDue } : {}),
          }
        : {}),
    };
  });

  const inHouse = stays.filter((s) => s.status === "checked_in").sort((a, b) => (a.roomCode ?? "").localeCompare(b.roomCode ?? "", undefined, { numeric: true }));
  const arrivals = stays.filter((s) => s.status === "confirmed").sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt));
  const departures = inHouse.filter((s) => s.departureAt < next).sort((a, b) => a.departureAt.localeCompare(b.departureAt));

  const occupantByRoom = new Map<string, ReceptionStay>();
  const reservedRooms = new Set<string>();
  for (const r of rows) {
    if (!r.room_unit_id) continue;
    const s = stays.find((x) => x.reservationId === r.id);
    if (r.status === "checked_in" && s) occupantByRoom.set(r.room_unit_id, s);
    else reservedRooms.add(r.room_unit_id);
  }

  const rooms: ReceptionRoom[] = units.map((u) => {
    const occ = occupantByRoom.get(u.id);
    let status = "Ready";
    if (occ) status = occ.departureAt < now.toISOString() ? "Overdue checkout" : "In-house";
    else if (reservedRooms.has(u.id)) status = "Reserved today";
    else if (u.status === "out_of_order") status = "Out of service";
    else if (u.status === "maintenance") status = "Maintenance";
    else if (u.status === "dirty" || u.status === "cleaning_in_progress") status = "Dirty";
    return {
      id: u.id,
      code: u.room_code,
      floor: num(u.floor),
      typeName: params.roomTypeNames.get(u.room_type_code) ?? u.room_type_code,
      status,
      occupant: occ ? occ.guestName : null,
    };
  });

  return sanitizeSnapshot({ slug: params.slug, generatedAt: now.toISOString(), currency: params.currency, arrivals, departures, inHouse, rooms });
}

/**
 * Why a request or note made offline can't go ahead, as a plain sentence for the review list. null = fine.
 * Only used for actions that carry a clientRef (made on a device), so the normal online screens behave as before.
 */
export function stayConflictMessage(stay: { status: string; confirmation_code?: string } | null, what: string): string | null {
  if (!stay) return `This booking is no longer there, so the ${what} was not saved. Tell the front desk lead if it still matters.`;
  if (stay.status === "checked_out") return `The guest has already checked out, so the ${what} was not saved. Tell the front desk lead if it still matters.`;
  if (stay.status === "cancelled" || stay.status === "no_show") return `This booking was ${stay.status === "no_show" ? "marked no-show" : "cancelled"}, so the ${what} was not saved.`;
  return null;
}
