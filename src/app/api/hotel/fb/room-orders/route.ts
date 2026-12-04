import { NextResponse } from "next/server";
import { loadRoomOrderQueue } from "@/lib/hms/room-orders/staff-queue";
import { fbForbidden, requireFbApi } from "../_lib";

/** GET /api/hotel/fb/room-orders?slug= — the outlet's "From rooms" queue (room service plan, RS-6). */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!slug) return NextResponse.json({ error: "Missing hotel." }, { status: 400 });
  const auth = await requireFbApi(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const denied = fbForbidden(auth.capabilities, "canUsePos");
  if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });

  const cards = await loadRoomOrderQueue(auth.service, auth.tenant.id);
  return NextResponse.json({ cards, capabilities: auth.capabilities });
}
