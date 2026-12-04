import { NextResponse } from "next/server";
import { z } from "zod";
import { loadPricingNow } from "@/lib/hms/fb-pricing";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { recordRoomOrderLimitHit } from "@/lib/hms/room-orders/abuse";
import { type RoomSession, readCookie, readRoomSession, ROOM_ORDER_COOKIE, roomSessionCookie } from "@/lib/hms/room-orders/access";
import {
  listGuestOrders,
  loadGuestMenu,
  loadGuestStay,
  orderingOpenState,
  placeGuestOrder,
  roomChargeOption,
} from "@/lib/hms/room-orders/guest-orders";
import {
  GUEST_LINE_NOTE_MAX,
  GUEST_LINE_QTY_MAX,
  GUEST_ORDER_LINES_MAX,
  GUEST_ORDER_NOTE_MAX,
  type GuestOrderingContext,
  hoursText,
} from "@/lib/hms/room-orders/guest-shared";
import { getRoomOrderSettings } from "@/lib/hms/room-orders/settings";
import { resolveWebHotel, type WebHotelContext } from "@/lib/hms/site/web-context";
import { clientIp, rateLimitShared } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * In-room ordering for a signed-in guest (the room session cookie from /session).
 *
 * GET  /api/public/room-orders            the menu, payment choices and "My orders".
 * GET  /api/public/room-orders?only=orders "My orders" alone (the page asks every 20s).
 * GET  /api/public/room-orders?qr=<code>  as GET, but 409 when the session is for another room's QR.
 * POST /api/public/room-orders            places an order. Priced here from the menu; the same
 *                                          `clientRef` twice makes one order.
 *
 * The hotel comes from the address, the stay and room from the session, never from the body.
 */

const noStore = { "Cache-Control": "private, no-store" };
const SIGNED_OUT = { error: "Please sign in with your room again.", signedIn: false };

const PlaceBody = z.object({
  clientRef: z.string().regex(/^[A-Za-z0-9-]{8,60}$/),
  payment: z.enum(["room", "on_delivery"]),
  notes: z.string().max(GUEST_ORDER_NOTE_MAX, `Keep the note to ${GUEST_ORDER_NOTE_MAX} characters.`).optional().nullable(),
  lines: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1).max(GUEST_LINE_QTY_MAX),
        optionIds: z.array(z.string().uuid()).max(40).default([]),
        notes: z.string().max(GUEST_LINE_NOTE_MAX, `Keep each note to ${GUEST_LINE_NOTE_MAX} characters.`).optional().nullable(),
      }),
    )
    .min(1, "Add something to your order first.")
    .max(GUEST_ORDER_LINES_MAX, "That's a lot for one order. Please split it in two."),
});

type Signed = { ok: true; tenantId: string; tenant: WebHotelContext; session: RoomSession } | { ok: false; response: NextResponse };

async function signedIn(request: Request): Promise<Signed> {
  const hotel = await resolveWebHotel(request);
  if (!hotel.ok) return { ok: false, response: hotel.response };
  const db = createServerSupabaseClient();
  const session = await readRoomSession(db, hotel.ctx.tenant.id, request, clientIp(request));
  if (!session) return { ok: false, response: NextResponse.json(SIGNED_OUT, { status: 401, headers: noStore }) };
  return { ok: true, tenantId: hotel.ctx.tenant.id, tenant: hotel.ctx, session };
}

/** Each use renews the session for another 24 hours; the cookie follows. */
function renewCookie(response: NextResponse, request: Request, session: RoomSession) {
  const token = readCookie(request.headers.get("cookie"), ROOM_ORDER_COOKIE);
  if (!token) return response;
  const cookie = roomSessionCookie(token, session.expiresAt);
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}

export async function GET(request: Request) {
  try {
    const auth = await signedIn(request);
    if (!auth.ok) return auth.response;
    const { tenantId, session } = auth;
    const limit = await rateLimitShared(`room-order-read:${session.sessionId}`, 120, 10 * 60 * 1000);
    if (!limit.ok) await recordRoomOrderLimitHit({ tenantId, kind: "refresh_session", key: session.sessionId, ip: clientIp(request), roomCode: session.roomCode, roomUnitId: session.roomUnitId, retryAfterSeconds: limit.retryAfterSeconds });
    if (!limit.ok) return NextResponse.json({ error: "Too many refreshes. Please wait a minute." }, { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSeconds) } });

    const db = createServerSupabaseClient();

    // Opened from a room's QR card: a phone signed in to another room must not land on that room's menu.
    const qr = new URL(request.url).searchParams.get("qr")?.toLowerCase();
    if (qr) {
      const { data: key } = await db.schema("hotel").from("room_order_keys").select("public_code").eq("tenant_id", tenantId).eq("room_unit_id", session.roomUnitId).maybeSingle();
      if ((key?.public_code as string | undefined)?.toLowerCase() !== qr) {
        return NextResponse.json({ error: "This phone is signed in to another room.", otherRoom: session.roomCode }, { status: 409, headers: noStore });
      }
    }

    const orders = await listGuestOrders(db, tenantId, session.reservationId);
    if (new URL(request.url).searchParams.get("only") === "orders") {
      return renewCookie(NextResponse.json({ orders }, { headers: noStore }), request, session);
    }

    const [settings, pricing, fbSettings, stay] = await Promise.all([
      getRoomOrderSettings(db, tenantId),
      loadPricingNow(db, tenantId),
      getTenantFbSettings(db, tenantId),
      loadGuestStay(db, tenantId, session.reservationId),
    ]);
    const openState = orderingOpenState(settings, pricing);
    const [menu, roomCharge] = await Promise.all([
      settings.outletId ? loadGuestMenu(db, tenantId, settings.outletId, pricing) : Promise.resolve({ outletName: null, categories: [] }),
      roomChargeOption(db, tenantId, session.reservationId, settings, stay),
    ]);
    const { tenant } = auth.tenant;

    const body: GuestOrderingContext = {
      hotel: {
        name: tenant.display_name?.trim() || tenant.name?.trim() || "Room service",
        logoUrl: tenant.logo_url ?? null,
        currency: normalizePricingSetup(tenant.pricing_setup).currency,
      },
      room: { code: session.roomCode, guestFirstName: stay.firstName },
      outletName: menu.outletName,
      open: openState.open && menu.categories.length > 0,
      closedReason: openState.open && menu.categories.length === 0 ? "The room service menu is empty right now. Please call the front desk." : openState.reason,
      hours: hoursText(settings.hoursOpen, settings.hoursClose),
      categories: menu.categories,
      maxOrderAmount: settings.maxOrderAmount,
      deliveryFee: settings.deliveryFee,
      billRates: fbSettings.billRates,
      needsStaffAccept: settings.needsStaffAccept,
      roomCharge,
      orders,
    };
    return renewCookie(NextResponse.json(body, { headers: noStore }), request, session);
  } catch (error) {
    console.error("[room orders GET]", error);
    return NextResponse.json({ error: "Couldn't load the menu. Please try again." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  try {
    const ip = clientIp(request);
    const ipLimit = await rateLimitShared(`room-order-place:ip:${ip}`, 30, 10 * 60 * 1000);
    if (!ipLimit.ok) {
      const hotel = await resolveWebHotel(request).catch(() => null);
      if (hotel?.ok) await recordRoomOrderLimitHit({ tenantId: hotel.ctx.tenant.id, kind: "order_ip", key: ip, ip, retryAfterSeconds: ipLimit.retryAfterSeconds });
      return NextResponse.json({ error: "Too many orders. Please wait a few minutes or call the front desk." }, { status: 429, headers: { ...noStore, "Retry-After": String(ipLimit.retryAfterSeconds) } });
    }

    const auth = await signedIn(request);
    if (!auth.ok) return auth.response;
    const { tenantId, session } = auth;

    const limit = await rateLimitShared(`room-order-place:${session.sessionId}`, 10, 10 * 60 * 1000);
    if (!limit.ok) await recordRoomOrderLimitHit({ tenantId, kind: "order_session", key: session.sessionId, ip, roomCode: session.roomCode, roomUnitId: session.roomUnitId, retryAfterSeconds: limit.retryAfterSeconds });
    if (!limit.ok) return NextResponse.json({ error: "Too many orders. Please wait a few minutes or call the front desk." }, { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSeconds) } });

    const parsed = PlaceBody.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check your order and try again." }, { status: 422, headers: noStore });
    const body = parsed.data;

    const db = createServerSupabaseClient();
    const settings = await getRoomOrderSettings(db, tenantId);
    const result = await placeGuestOrder(db, {
      tenantId,
      session,
      settings,
      order: {
        clientRef: body.clientRef,
        payment: body.payment,
        notes: body.notes?.trim() || null,
        lines: body.lines.map((l) => ({ menuItemId: l.menuItemId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes?.trim() || null })),
      },
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: noStore });

    const orders = await listGuestOrders(db, tenantId, session.reservationId);
    return renewCookie(
      NextResponse.json({ ok: true, duplicate: result.duplicate, order: orders.find((o) => o.id === result.orderId) ?? null, orders }, { headers: noStore }),
      request,
      session,
    );
  } catch (error) {
    console.error("[room orders POST]", error);
    return NextResponse.json({ error: "Your order didn't go through. Please try again or call the front desk." }, { status: 500, headers: noStore });
  }
}
