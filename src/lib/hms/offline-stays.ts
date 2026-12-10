import type { SupabaseClient } from "@supabase/supabase-js";
import { findFreeRooms } from "@/lib/hms/reservation-availability";
import { loadChannelTenant } from "@/lib/hms/channels/service";
import { syncNow } from "@/lib/hms/channels/sync";
import { getProvider } from "@/lib/hms/channels/adapters";

/*
 * Rooms and stays offline (plan OF-7), server side. The clash rules of plan section 6 share these helpers:
 * when a room was taken by a change that synced first, the booking keeps its room type, loses the room, and
 * the front desk is shown free rooms of the same type to pick from.
 */

const day = (iso: string) => iso.slice(0, 10);

/** Up to `limit` rooms of this type free for the stay's nights, as room codes. Never throws. */
export async function suggestFreeRooms(
  service: SupabaseClient,
  p: { tenantId: string; roomTypeCode: string | null; arrivalAt: string; departureAt: string; excludeReservationId?: string; limit?: number },
): Promise<string[]> {
  try {
    const from = day(p.arrivalAt);
    let to = day(p.departureAt);
    if (to <= from) to = new Date(Date.parse(`${from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const free = await findFreeRooms(service, { tenantId: p.tenantId, fromDay: from, toDay: to, roomTypeCode: p.roomTypeCode, excludeReservationId: p.excludeReservationId ?? null });
    // A room with someone in it now never counts, whatever the dates say.
    const { data: occupied } = await service.schema("hotel").from("reservations").select("room_unit_id").eq("tenant_id", p.tenantId).eq("status", "checked_in");
    const busy = new Set(((occupied ?? []) as { room_unit_id: string | null }[]).map((r) => r.room_unit_id).filter(Boolean));
    const clean = (s: string) => (s === "dirty" || s === "cleaning_in_progress" || s === "maintenance" ? 1 : 0);
    return free
      .filter((r) => !busy.has(r.id))
      .sort((a, b) => clean(String(a.status)) - clean(String(b.status)))
      .slice(0, p.limit ?? 5)
      .map((r) => String(r.roomCode));
  } catch {
    return [];
  }
}

export function suggestionText(codes: string[], typeName?: string | null): string {
  if (!codes.length) return `No ${typeName ? `${typeName} ` : ""}room is free right now: pick another type or move a booking.`;
  return `Free ${typeName ? `${typeName} ` : ""}rooms: ${codes.join(", ")}.`;
}

/** "Needs a new room": what the front desk sees when the room went to someone else first. */
export function needsNewRoomMessage(p: { guestName: string; roomCode: string; did: string; suggestions: string[]; typeName?: string | null }): string {
  return `Needs a new room: ${p.guestName}. Room ${p.roomCode} was taken by a change that reached the server first, so ${p.did} The booking is kept without a room. ${suggestionText(p.suggestions, p.typeName)}`;
}

/** The guest's name and how to reach them, for "Balance after check-out". */
export async function guestContact(service: SupabaseClient, reservationId: string): Promise<{ name: string; phone: string | null; email: string | null }> {
  const { data } = await service.schema("hotel").from("reservation_guests").select("is_primary,guests(first_name,last_name,phone,email)").eq("reservation_id", reservationId);
  type G = { first_name: string; last_name: string; phone: string | null; email: string | null };
  const links = (data ?? []) as unknown as { is_primary: boolean; guests: G | G[] | null }[];
  const pick = links.find((l) => l.is_primary) ?? links[0];
  const g = Array.isArray(pick?.guests) ? pick?.guests[0] : pick?.guests;
  return { name: g ? `${g.first_name} ${g.last_name}`.trim() : "Guest", phone: g?.phone?.trim() || null, email: g?.email?.trim() || null };
}

/**
 * Tells the channel manager the new availability straight after a room or booking change that waited on a
 * device (plan section 6, "Messages out"). Only the nights marked as changed are sent. Never holds up the action.
 */
export async function resyncChannelsAfterOffline(service: SupabaseClient, tenantId: string, reason: string): Promise<void> {
  try {
    const tenant = await loadChannelTenant(service, tenantId);
    if (!tenant) return;
    await syncNow(service, getProvider(), tenant, { reason });
  } catch (e) {
    console.warn("[offline] channel re-sync failed", e);
  }
}
