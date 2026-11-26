import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { buildReceptionSnapshot } from "@/lib/hms/reception-offline";

const Query = z.object({ slug: z.string().min(1) });

/**
 * The saved copy Reception keeps on the device for offline lookups: today's arrivals and departures, who is
 * in the house, and the room board. Guest name, room, dates, phone and balance owed only. No ID numbers,
 * email, birth dates, payment methods or folio lines are ever read. Never cached by the browser or the worker.
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = Query.parse({ slug: url.searchParams.get("slug") });
    const auth = await requireHotelApiSection(query.slug, ["frontdesk", "reservations"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const roomTypeNames = new Map(normalizeRoomTypes(auth.tenant.room_types).map((t) => [t.id, t.name]));
    const snapshot = await buildReceptionSnapshot(auth.service, {
      tenantId: auth.tenant.id,
      slug: query.slug,
      currency: normalizePricingSetup(auth.tenant.pricing_setup).currency,
      roomTypeNames,
    });
    return NextResponse.json({ ok: true, snapshot }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    console.error("[frontdesk offline-snapshot GET]", e);
    return NextResponse.json({ error: "Could not prepare the saved copy." }, { status: 500 });
  }
}
