import { notFound } from "next/navigation";
import GuestOrderApp from "@/components/hms/room-orders/GuestOrderApp";
import { loadOrderPageHotel } from "./_lib";

/**
 * /order: where the hotel's one QR card points. The guest is signed in already, or signs in with
 * their room number and surname (and the stay's PIN while the hotel asks for it).
 */
export default async function OrderPage({ params }: { params: Promise<{ slug: string }> }) {
  const hotel = await loadOrderPageHotel((await params).slug);
  if (!hotel) notFound();
  return <GuestOrderApp hotel={hotel} entry={{ way: "qr" }} />;
}
