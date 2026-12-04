import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RoomQrCards } from "@/components/hms/fb/print/RoomQrCards";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { ensureRoomKey } from "@/lib/hms/room-orders/access";
import { getRoomOrderSettings } from "@/lib/hms/room-orders/settings";
import { listRoomsForSetup, roomCardUrl, roomOrderBase } from "@/lib/hms/room-orders/setup";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Room QR cards", robots: { index: false } };

/** Printable "Scan to order" cards: one for the whole hotel, or one per room (docs/HMS_ROOM_SERVICE_PLAN.md, RS-8). */
export default async function RoomQrCardsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (!access.userId) redirect(`/auth/login?from=${encodeURIComponent(`/hms-print/${slug}/room-cards`)}`);
  const allowed = access.canAccessAllDepartments || access.allowedSections.includes("restaurant-bar-settings") || access.allowedSections.includes("restaurant-bar");
  if (!allowed) return <p className="p-8 text-base text-slate-700">Only restaurant managers can print room cards.</p>;
  const tenant = await getHotelTenantBySlug(slug);
  if (!tenant) return <p className="p-8 text-base text-slate-700">Property not found.</p>;

  const db = createServerSupabaseClient();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const [rooms, { base, onHotelSite }, settings] = await Promise.all([
    listRoomsForSetup(db, tenant.id),
    roomOrderBase(tenant.id, slug, `${proto}://${host}`),
    getRoomOrderSettings(db, tenant.id),
  ]);

  let cards: { roomCode: string; url: string }[];
  try {
    // The printed code is made the first time a room needs it and never changes after that.
    cards = await Promise.all(rooms.map(async (r) => ({ roomCode: r.roomCode, url: roomCardUrl(base, (await ensureRoomKey(db, tenant.id, r.id)).publicCode) })));
  } catch (e) {
    console.warn("[room cards] room keys not made", e);
    return <p className="p-8 text-base text-slate-700">Room service isn&rsquo;t set up in the database yet. Run the room service migrations first.</p>;
  }

  return (
    <RoomQrCards
      hotelName={access.hotelDisplayName}
      cards={cards}
      hotelUrl={base}
      pinWayOn={settings.acceptWays.includes("pin")}
      onHotelSite={onHotelSite}
    />
  );
}
