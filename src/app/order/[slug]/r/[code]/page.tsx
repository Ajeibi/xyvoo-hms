import { notFound, redirect } from "next/navigation";
import { loadOrderPageHotel } from "../../_lib";

/**
 * /order/r/<code>: an old per-room QR card. The hotel now has one QR card for every room, so an
 * old card still in a room just opens the hotel's ordering page, where the guest types their room.
 */
export default async function OldRoomQrPage({ params }: { params: Promise<{ slug: string; code: string }> }) {
  const { slug } = await params;
  const hotel = await loadOrderPageHotel(slug);
  if (!hotel) notFound();
  redirect(hotel.basePath);
}
