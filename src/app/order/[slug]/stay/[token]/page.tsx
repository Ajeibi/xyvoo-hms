import { notFound } from "next/navigation";
import GuestOrderApp from "@/components/hms/room-orders/GuestOrderApp";
import { loadOrderPageHotel } from "../../_lib";

/**
 * /order/stay/<token>: the "My stay" link sent at check-in. The page signs the guest in from the
 * browser (not on load of the HTML), so a link preview fetched by a chat app opens no session.
 */
export default async function MyStayPage({ params }: { params: Promise<{ slug: string; token: string }> }) {
  const { slug, token } = await params;
  const hotel = await loadOrderPageHotel(slug);
  if (!hotel || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) notFound();
  return <GuestOrderApp hotel={hotel} entry={{ way: "link", token }} />;
}
