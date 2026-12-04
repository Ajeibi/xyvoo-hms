import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { sendMyStayLink } from "@/lib/hms/room-orders/setup";
import { getHotelSite } from "@/lib/hms/site/site";
import { rateLimitShared } from "@/lib/rate-limit";

/**
 * POST /api/hotel/frontdesk/room-orders/send-link — emails the guest the "My stay" ordering link
 * made at check-in (room service plan, RS-8). SMS and WhatsApp come later.
 */

const BodySchema = z.object({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  linkToken: z.string().min(20).max(200),
});

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ["frontdesk", "reservations"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const limited = await rateLimitShared(`room-order-link:${auth.tenant.id}:${body.reservationId}`, 5, 60 * 60 * 1000);
    if (!limited.ok) return NextResponse.json({ error: "That link has been sent several times already. Try again later." }, { status: 429 });

    const site = await getHotelSite(auth.tenant.id).catch(() => null);
    const result = await sendMyStayLink(auth.service, {
      tenantId: auth.tenant.id,
      slug: body.slug,
      reservationId: body.reservationId,
      linkToken: body.linkToken,
      origin: new URL(req.url).origin,
      hotelName: auth.tenant.display_name?.trim() || auth.tenant.name?.trim() || "the hotel",
      replyTo: site?.reservationsEmail ?? null,
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "room_order_link_sent",
      entityType: "reservation",
      entityId: body.reservationId,
      after: { channel: "email" },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, to: result.to });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
