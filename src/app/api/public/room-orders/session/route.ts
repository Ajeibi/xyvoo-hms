import { NextResponse } from "next/server";
import { z } from "zod";
import { openRoomSession, readRoomSession, ROOM_ORDER_COOKIE, ROOM_ORDER_NEUTRAL_ERROR, roomSessionCookie } from "@/lib/hms/room-orders/access";
import { resolveWebHotel } from "@/lib/hms/site/web-context";
import { clientIp } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * POST /api/public/room-orders/session: a guest signs in to order from their room, by the room's QR
 * card + surname, the "My stay" link, or room + surname + PIN. Sets the httpOnly room session cookie.
 * Every failure gets the same neutral answer (openRoomSession rate-limits and locks the room).
 * DELETE signs out on this phone.
 */

const Body = z.discriminatedUnion("way", [
  z.object({ way: z.literal("qr"), code: z.string().min(4).max(40), secret: z.string().max(100).optional(), surname: z.string().min(1).max(80) }),
  z.object({ way: z.literal("link"), token: z.string().min(20).max(100) }),
  z.object({ way: z.literal("pin"), roomCode: z.string().min(1).max(20), surname: z.string().min(1).max(80), pin: z.string().regex(/^\d{4}$/) }),
]);

const noStore = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: ROOM_ORDER_NEUTRAL_ERROR }, { status: 422, headers: noStore });
  const input = parsed.data;

  try {
    const hotel = await resolveWebHotel(request);
    if (!hotel.ok) return hotel.response;
    const db = createServerSupabaseClient();
    const result = await openRoomSession(db, {
      tenantId: hotel.ctx.tenant.id,
      ip: clientIp(request),
      way: input.way,
      ...(input.way === "qr" ? { publicCode: input.code, secret: input.secret, surname: input.surname } : {}),
      ...(input.way === "link" ? { stayLinkToken: input.token } : {}),
      ...(input.way === "pin" ? { roomCode: input.roomCode, surname: input.surname, pin: input.pin } : {}),
    });
    if (!result.ok) {
      const headers: Record<string, string> = { ...noStore };
      if (result.retryAfterSeconds) headers["Retry-After"] = String(result.retryAfterSeconds);
      return NextResponse.json({ error: result.error }, { status: result.retryAfterSeconds ? 429 : 404, headers });
    }
    const response = NextResponse.json({ ok: true, room: result.roomCode }, { headers: noStore });
    const cookie = roomSessionCookie(result.token, result.expiresAt);
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    return response;
  } catch (error) {
    console.error("[room orders session]", error);
    return NextResponse.json({ error: "Something went wrong. Please try again or call the front desk." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  try {
    const hotel = await resolveWebHotel(request);
    if (!hotel.ok) return hotel.response;
    const db = createServerSupabaseClient();
    const session = await readRoomSession(db, hotel.ctx.tenant.id, request);
    if (session) {
      await db.schema("hotel").from("room_order_sessions").update({ ended_at: new Date().toISOString(), ended_reason: "signed_out" }).eq("id", session.sessionId);
    }
  } catch (error) {
    console.error("[room orders sign out]", error);
  }
  const response = NextResponse.json({ ok: true }, { headers: noStore });
  response.cookies.set(ROOM_ORDER_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
