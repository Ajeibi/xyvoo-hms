import type { SupabaseClient } from "@supabase/supabase-js";
import { hashSecret, sameHash } from "@/lib/hms/room-orders/access";
import { getHotelSite } from "@/lib/hms/site/site";
import { storefrontUrl } from "@/lib/store/subdomain";
import { badge, detailsPanel } from "@/lib/mail/layout";
import { sendBrandedEmail } from "@/lib/mail/mailtrap";

/**
 * Set-up and front-desk pieces of in-room ordering (docs/HMS_ROOM_SERVICE_PLAN.md, RS-8). Server only.
 */

/**
 * Where the guest's ordering pages are. On the hotel's own website address (proxied to
 * src/app/order/[slug]) when it has one; otherwise on this app's address, so cards can still be
 * printed and tried while the website isn't set up.
 */
export async function roomOrderBase(tenantId: string, slug: string, origin: string): Promise<{ base: string; onHotelSite: boolean }> {
  const site = await getHotelSite(tenantId).catch(() => null);
  if (site?.address) return { base: `${storefrontUrl(site.address)}/order`, onHotelSite: true };
  return { base: `${origin.replace(/\/$/, "")}/order/${encodeURIComponent(slug)}`, onHotelSite: false };
}

export const roomCardUrl = (base: string, publicCode: string) => `${base}/r/${encodeURIComponent(publicCode)}`;
export const myStayLinkUrl = (base: string, linkToken: string) => `${base}/stay/${encodeURIComponent(linkToken)}`;

export type RoomForCards = { id: string; roomCode: string; floor: number | null; extension: string | null };

/** The hotel's rooms in room-number order, with their phone extensions (when that column exists). */
export async function listRoomsForSetup(db: SupabaseClient, tenantId: string): Promise<RoomForCards[]> {
  const withExt = await db.schema("hotel").from("room_units").select("id,room_code,floor,phone_extension").eq("tenant_id", tenantId);
  const res = withExt.error ? await db.schema("hotel").from("room_units").select("id,room_code,floor").eq("tenant_id", tenantId) : withExt;
  const rows = (res.data ?? []) as { id: string; room_code: string; floor: number | null; phone_extension?: string | null }[];
  return rows
    .map((r) => ({ id: r.id, roomCode: r.room_code, floor: r.floor ?? null, extension: r.phone_extension?.trim() || null }))
    .sort((a, b) => a.roomCode.localeCompare(b.roomCode, undefined, { numeric: true }));
}

/** Saves each room's phone extension; blank clears it (the room number is used). */
export async function saveRoomExtensions(
  db: SupabaseClient,
  tenantId: string,
  rooms: { roomUnitId: string; extension: string | null }[],
): Promise<{ ok: true; saved: number } | { ok: false; error: string }> {
  let saved = 0;
  for (const r of rooms) {
    const ext = r.extension?.trim() || null;
    if (ext && !/^[0-9A-Za-z*#+ -]{1,12}$/.test(ext)) return { ok: false, error: `"${ext}" isn't a phone extension. Use up to 12 digits.` };
    const { error } = await db.schema("hotel").from("room_units").update({ phone_extension: ext }).eq("tenant_id", tenantId).eq("id", r.roomUnitId);
    if (error) {
      if (/phone_extension/.test(error.message)) return { ok: false, error: "Run the room service migration (20261130130000) first." };
      return { ok: false, error: error.message };
    }
    saved += 1;
  }
  return { ok: true, saved };
}

type StayForLink = {
  id: string;
  status: string;
  confirmation_code: string;
  room_order_link_hash: string | null;
  room_units: { room_code: string | null } | { room_code: string | null }[] | null;
  reservation_guests: { is_primary: boolean; guests: { first_name: string | null; email: string | null } | { first_name: string | null; email: string | null }[] | null }[] | null;
};

/**
 * Emails the guest their "My stay" link, made at check-in. The link token comes back from the
 * check-in screen and must match the stay's stored hash, so only the link just issued can be sent,
 * and only to the guest's own email on file.
 */
export async function sendMyStayLink(
  db: SupabaseClient,
  input: { tenantId: string; slug: string; reservationId: string; linkToken: string; origin: string; hotelName: string; replyTo?: string | null },
): Promise<{ ok: true; to: string } | { ok: false; status: number; error: string }> {
  const { data, error } = await db
    .schema("hotel")
    .from("reservations")
    .select("id,status,confirmation_code,room_order_link_hash,room_units!room_unit_id(room_code),reservation_guests(is_primary,guests(first_name,email))")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.reservationId)
    .maybeSingle();
  if (error || !data) return { ok: false, status: 404, error: "Stay not found." };
  const stay = data as unknown as StayForLink;
  if (stay.status !== "checked_in") return { ok: false, status: 409, error: "The guest isn't checked in." };
  if (!sameHash(stay.room_order_link_hash, hashSecret(input.linkToken))) {
    return { ok: false, status: 409, error: "That link is no longer the stay's current one. A new one is made at each check-in." };
  }

  const guests = stay.reservation_guests ?? [];
  const primary = guests.find((g) => g.is_primary) ?? guests[0];
  const guest = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
  const to = guest?.email?.trim();
  if (!to) return { ok: false, status: 400, error: "The guest has no email address on file. Add one to their profile first." };
  const room = Array.isArray(stay.room_units) ? stay.room_units[0]?.room_code : stay.room_units?.room_code;

  const { base } = await roomOrderBase(input.tenantId, input.slug, input.origin);
  const link = myStayLinkUrl(base, input.linkToken);
  const hello = guest?.first_name?.trim() ? `Hello ${guest.first_name.trim()}` : "Hello";
  const intro = `${hello}, welcome to ${input.hotelName}. Order food and drinks to your room from your phone with this link. It works until you check out.`;
  const subject = `Order to your room at ${input.hotelName}`;
  const text = [intro, "", `Room: ${room ?? "-"}`, `Booking: ${stay.confirmation_code}`, "", `Order here: ${link}`, "", "Keep this email to yourself: anyone with the link can order to your room.", input.hotelName].join("\n");
  try {
    await sendBrandedEmail({
      to,
      subject,
      text,
      replyTo: input.replyTo ?? null,
      layout: {
        preheader: `${input.hotelName}: order food and drinks to room ${room ?? ""}.`,
        badges: [badge("My stay", "blue")],
        title: "Order to your room",
        intro,
        body: detailsPanel([
          { label: "Room", value: room ?? "-" },
          { label: "Booking", value: stay.confirmation_code },
        ]),
        buttons: [{ label: "Open the menu", href: link }],
        footerNote: "Keep this email to yourself: anyone with the link can order to your room until you check out.",
      },
    });
  } catch (e) {
    console.warn("[room orders] My stay link not sent", e instanceof Error ? e.message : e);
    return { ok: false, status: 502, error: "The email didn't send. Try again in a moment." };
  }
  return { ok: true, to };
}
