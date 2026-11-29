import { notFound } from "next/navigation";
import GuestOrderApp from "@/components/hms/room-orders/GuestOrderApp";
import { loadOrderPageHotel } from "../../_lib";

/** /order/r/<code>: the room's QR card. The guest types their surname to start. */
export default async function RoomQrPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; code: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, code } = await params;
  const hotel = await loadOrderPageHotel(slug);
  if (!hotel || !/^[a-z0-9]{4,40}$/i.test(code)) notFound();
  const k = (await searchParams).k;
  const secret = typeof k === "string" && k.length <= 100 ? k : undefined;
  return <GuestOrderApp hotel={hotel} entry={{ way: "qr", code: code.toLowerCase(), secret }} />;
}
