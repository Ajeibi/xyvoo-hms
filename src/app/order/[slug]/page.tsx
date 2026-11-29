import { notFound } from "next/navigation";
import GuestOrderApp from "@/components/hms/room-orders/GuestOrderApp";
import { loadOrderPageHotel } from "./_lib";

/** /order: the guest is signed in already, or signs in with room + surname + PIN (the fallback way in). */
export default async function OrderPage({ params }: { params: Promise<{ slug: string }> }) {
  const hotel = await loadOrderPageHotel((await params).slug);
  if (!hotel) notFound();
  return <GuestOrderApp hotel={hotel} entry={{ way: "pin" }} />;
}
