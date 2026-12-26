import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { LIVE_AREAS, liveStamp, type LiveArea } from "@/lib/hms/live-stamp";

/**
 * GET /api/hotel/live-check?slug=&area=frontdesk|inventory — has anything on these screens changed?
 * Answers with a code to compare with the last one, so a screen reloads only when there is something new.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const slug = params.get("slug") ?? "";
  const area = params.get("area") as LiveArea;
  if (!slug || !LIVE_AREAS.includes(area)) return NextResponse.json({ error: "Missing hotel or area." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const stamp = await liveStamp(auth.service, auth.tenant.id, area);
  if (!stamp) return NextResponse.json({ error: "Could not check for changes." }, { status: 503 });
  return NextResponse.json({ stamp }, { headers: { "Cache-Control": "no-store" } });
}
