import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { listWaitingRoomOrders } from "@/lib/hms/room-orders/staff-queue";

/**
 * GET /api/hotel/frontdesk/room-orders/waiting?slug= — orders from rooms that nobody has accepted
 * for 5 minutes or more, for the front desk to chase (room service plan, RS-6).
 */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!slug) return NextResponse.json({ error: "Missing hotel." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const orders = await listWaitingRoomOrders(auth.service, auth.tenant.id);
  return NextResponse.json({ orders });
}
