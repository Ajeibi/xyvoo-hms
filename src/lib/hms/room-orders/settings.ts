import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The hotel's in-room ordering switches (hotel.room_order_settings, one row per hotel).
 * A hotel with no row gets the defaults: switched off, every way in allowed, charge to room
 * allowed, staff must accept each order, open all day, no order limit and no delivery fee.
 */

/**
 * Ways in, as stored in `accept_ways`. One QR code serves the whole hotel:
 * - "qr":   the hotel QR card → the guest types their room number and surname;
 * - "link": the "My stay" link sent at check-in;
 * - "pin":  not a way of its own any more; its presence means the hotel QR also asks for the stay's
 *           4-digit PIN (`askPin`). A stored "pin" alone (older rows) still turns the room sign-in on.
 * Sessions keep the way they came in by (`way_in`), so old "pin" sessions stay readable.
 */
export const ROOM_ORDER_WAYS = ["qr", "link", "pin"] as const;
export type RoomOrderWay = (typeof ROOM_ORDER_WAYS)[number];

export type RoomOrderSettings = {
  enabled: boolean;
  outletId: string | null;
  allowRoomCharge: boolean;
  /** Ways a guest can sign in: "qr" (hotel QR, room + surname) and "link"; "pin" means askPin. */
  acceptWays: RoomOrderWay[];
  /** The hotel QR sign-in also asks for the 4-digit PIN given at check-in. On unless switched off. */
  askPin: boolean;
  /** "HH:MM", hotel-local; both null means always open. */
  hoursOpen: string | null;
  hoursClose: string | null;
  maxOrderAmount: number | null;
  needsStaffAccept: boolean;
  deliveryFee: number | null;
};

export const DEFAULT_ROOM_ORDER_SETTINGS: RoomOrderSettings = {
  enabled: false,
  outletId: null,
  allowRoomCharge: true,
  acceptWays: [...ROOM_ORDER_WAYS],
  askPin: true,
  hoursOpen: null,
  hoursClose: null,
  maxOrderAmount: null,
  needsStaffAccept: true,
  deliveryFee: null,
};

const COLUMNS = "enabled,outlet_id,allow_room_charge,accept_ways,hours_open,hours_close,max_order_amount,needs_staff_accept,delivery_fee";

function money(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** "08:30:00" → "08:30"; anything else → null. */
function hhmm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? `${m[1]}:${m[2]}` : null;
}

function ways(value: unknown): RoomOrderWay[] {
  if (!Array.isArray(value)) return [...ROOM_ORDER_WAYS];
  // "pin" on its own was the old room + surname + PIN form: it is the hotel QR sign-in now.
  const stored = value.includes("pin") && !value.includes("qr") ? [...value, "qr"] : value;
  return ROOM_ORDER_WAYS.filter((w) => stored.includes(w));
}

/** Can the guest sign in from the hotel QR (room number + surname)? */
export function roomSignInOn(settings: Pick<RoomOrderSettings, "acceptWays">): boolean {
  return settings.acceptWays.includes("qr");
}

/** A database row (or nothing) → settings, every missing or bad value taking its default. */
export function mapRoomOrderSettings(row: Record<string, unknown> | null | undefined): RoomOrderSettings {
  if (!row) return { ...DEFAULT_ROOM_ORDER_SETTINGS, acceptWays: [...DEFAULT_ROOM_ORDER_SETTINGS.acceptWays] };
  const open = hhmm(row.hours_open);
  const close = hhmm(row.hours_close);
  // Only one of the two set reads as "always open", never as a half-open window.
  const hoursSet = open !== null && close !== null;
  const acceptWays = ways(row.accept_ways);
  return {
    enabled: row.enabled === true,
    outletId: typeof row.outlet_id === "string" ? row.outlet_id : null,
    allowRoomCharge: row.allow_room_charge !== false,
    acceptWays,
    askPin: acceptWays.includes("pin"),
    hoursOpen: hoursSet ? open : null,
    hoursClose: hoursSet ? close : null,
    maxOrderAmount: money(row.max_order_amount),
    needsStaffAccept: row.needs_staff_accept !== false,
    deliveryFee: money(row.delivery_fee),
  };
}

export async function getRoomOrderSettings(supabase: SupabaseClient, tenantId: string): Promise<RoomOrderSettings> {
  const { data, error } = await supabase.schema("hotel").from("room_order_settings").select(COLUMNS).eq("tenant_id", tenantId).maybeSingle();
  if (error) console.warn("[room orders] settings not read, using defaults", error.message);
  return mapRoomOrderSettings((data as Record<string, unknown> | null) ?? null);
}

/** Is ordering open at this hotel-local "HH:MM"? A close before the open runs past midnight. */
export function roomOrderingOpenAt(settings: Pick<RoomOrderSettings, "hoursOpen" | "hoursClose">, localTime: string): boolean {
  const { hoursOpen: open, hoursClose: close } = settings;
  if (!open || !close || open === close) return true;
  return open < close ? localTime >= open && localTime < close : localTime >= open || localTime < close;
}

export type RoomOrderSettingsPatch = Partial<RoomOrderSettings>;

export async function updateRoomOrderSettings(
  supabase: SupabaseClient,
  tenantId: string,
  patch: RoomOrderSettingsPatch,
  userId: string | null,
): Promise<{ ok: true; settings: RoomOrderSettings } | { ok: false; error: string }> {
  const update: Record<string, unknown> = { tenant_id: tenantId, updated_by: userId, updated_at: new Date().toISOString() };
  if (patch.enabled !== undefined) update.enabled = patch.enabled;
  if (patch.outletId !== undefined) update.outlet_id = patch.outletId;
  if (patch.allowRoomCharge !== undefined) update.allow_room_charge = patch.allowRoomCharge;
  if (patch.acceptWays !== undefined || patch.askPin !== undefined) {
    const before = await getRoomOrderSettings(supabase, tenantId);
    const wanted = patch.acceptWays ?? before.acceptWays;
    const askPin = patch.askPin ?? (patch.acceptWays !== undefined ? patch.acceptWays.includes("pin") : before.askPin);
    const signIn = (["qr", "link"] as const).filter((w) => wanted.includes(w));
    if (signIn.length === 0) return { ok: false, error: "Keep at least one way for guests to sign in." };
    update.accept_ways = ROOM_ORDER_WAYS.filter((w) => (w === "pin" ? askPin : signIn.includes(w)));
  }
  if (patch.hoursOpen !== undefined || patch.hoursClose !== undefined) {
    const open = patch.hoursOpen == null ? null : hhmm(patch.hoursOpen);
    const close = patch.hoursClose == null ? null : hhmm(patch.hoursClose);
    if ((patch.hoursOpen != null && !open) || (patch.hoursClose != null && !close)) return { ok: false, error: "Opening hours must be times like 07:00." };
    if ((open === null) !== (close === null)) return { ok: false, error: "Give both an opening and a closing time, or neither for always open." };
    update.hours_open = open;
    update.hours_close = close;
  }
  if (patch.maxOrderAmount !== undefined) {
    if (patch.maxOrderAmount !== null && !(patch.maxOrderAmount > 0)) return { ok: false, error: "The order limit must be more than zero, or empty for no limit." };
    update.max_order_amount = patch.maxOrderAmount;
  }
  if (patch.needsStaffAccept !== undefined) update.needs_staff_accept = patch.needsStaffAccept;
  if (patch.deliveryFee !== undefined) {
    if (patch.deliveryFee !== null && !(patch.deliveryFee >= 0)) return { ok: false, error: "The delivery fee can't be below zero." };
    update.delivery_fee = patch.deliveryFee || null;
  }

  if (patch.outletId) {
    const { data: outlet } = await supabase.schema("hotel").from("fb_outlets").select("id").eq("tenant_id", tenantId).eq("id", patch.outletId).maybeSingle();
    if (!outlet) return { ok: false, error: "That outlet wasn't found." };
  }

  const { error } = await supabase.schema("hotel").from("room_order_settings").upsert(update, { onConflict: "tenant_id" });
  if (error) return { ok: false, error: error.message };
  return { ok: true, settings: await getRoomOrderSettings(supabase, tenantId) };
}
