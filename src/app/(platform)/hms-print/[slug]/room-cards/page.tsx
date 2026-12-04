import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RoomQrCards } from "@/components/hms/fb/print/RoomQrCards";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getRoomOrderSettings, roomSignInOn } from "@/lib/hms/room-orders/settings";
import { roomOrderBase } from "@/lib/hms/room-orders/setup";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Room service QR code", robots: { index: false } };

/** The hotel's one printable "Scan to order" QR, as cards, a table tent or a poster (docs/HMS_ROOM_SERVICE_PLAN.md, RS-8). */
export default async function RoomQrCardsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (!access.userId) redirect(`/auth/login?from=${encodeURIComponent(`/hms-print/${slug}/room-cards`)}`);
  const allowed = access.canAccessAllDepartments || access.allowedSections.includes("restaurant-bar-settings") || access.allowedSections.includes("restaurant-bar");
  if (!allowed) return <p className="p-8 text-base text-slate-700">Only restaurant managers can print the room service QR code.</p>;
  const tenant = await getHotelTenantBySlug(slug);
  if (!tenant) return <p className="p-8 text-base text-slate-700">Property not found.</p>;

  const db = createServerSupabaseClient();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const [{ base, onHotelSite }, settings] = await Promise.all([roomOrderBase(tenant.id, slug, `${proto}://${host}`), getRoomOrderSettings(db, tenant.id)]);

  return <RoomQrCards hotelName={access.hotelDisplayName} hotelUrl={base} askPin={settings.askPin} roomSignInOn={roomSignInOn(settings)} onHotelSite={onHotelSite} />;
}
