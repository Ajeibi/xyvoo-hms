import { NextResponse } from "next/server";
import { z } from "zod";
import { managerApproved, requireReservationsApi, todayDay } from "@/lib/hms/reservations-api";
import { createReservation } from "@/lib/hms/reservation-create";
import { assertBookingOptionAllowed } from "@/lib/hms/booking-options";
import { sendReservationEmail } from "@/lib/hms/reservation-emails";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { resyncChannelsAfterOffline, suggestFreeRooms } from "@/lib/hms/offline-stays";

/**
 * POST /api/hotel/reservations — make a booking for a future stay.
 * A room type that is sold out is refused unless a manager overrides it (their PIN, or an admin).
 * Offline (plan OF-7): a booking made with no connection is kept when it syncs. Sold out by then, it is made
 * anyway, marked "Overbooked" and sent to Needs attention for the reservations head; its room taken by then,
 * it is made without the room, with free rooms of the type suggested.
 */

const Body = offlineMetaSchema.extend({
  slug: z.string().min(1),
  arrivalDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the arrival date."),
  departureDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the departure date."),
  roomTypeCode: z.string().min(1, "Choose a room type."),
  roomUnitId: z.string().uuid().nullable().optional(),
  adults: z.coerce.number().int().min(1).max(20),
  children: z.coerce.number().int().min(0).max(20).default(0),
  guestId: z.string().uuid().nullable().optional(),
  newGuest: z
    .object({
      title: z.string().max(20).nullable().optional(),
      firstName: z.string().trim().min(1, "Enter the guest's first name.").max(80),
      lastName: z.string().trim().min(1, "Enter the guest's last name.").max(80),
      phone: z.string().trim().max(40).default(""),
      email: z.union([z.string().trim().email("Enter a valid email address.").max(160), z.literal("")]).default(""),
    })
    .nullable()
    .optional(),
  // A built-in value or one of the hotel's own; checked against the hotel's list below.
  source: z.string().trim().min(1).max(80).default("phone"),
  marketSegment: z.string().trim().min(1).max(80).optional(),
  purpose: z.enum(["leisure", "business", "transit"]).optional(),
  bookingChannel: z.string().max(120).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  vip: z.boolean().optional(),
  requestedRoomUnitId: z.string().uuid().nullable().optional(),
  travelAgentId: z.string().uuid().nullable().optional(),
  allotmentId: z.string().uuid().nullable().optional(),
  sendEmail: z.boolean().optional(),
  overrideReason: z.string().trim().max(300).optional(),
  managerPin: z.string().optional(),
  ratePlan: z.string().max(80).nullish(),
  arCustomerId: z.string().uuid().nullish(),
  restrictionOverrideReason: z.string().trim().max(300).optional(),
});

/** A booking made with no connection is accepted for three days. */
const RESERVATION_MAX_AGE_HOURS = 72;

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const auth = await requireReservationsApi(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const optionError =
      (await assertBookingOptionAllowed(auth.service, auth.tenant.id, "source", body.source)) ??
      (body.marketSegment ? await assertBookingOptionAllowed(auth.service, auth.tenant.id, "segment", body.marketSegment) : null);
    if (optionError) return NextResponse.json({ error: optionError }, { status: 400 });

    let overrideLimit: { reason: string } | null = null;
    if (body.overrideReason) {
      if (!(await managerApproved(auth, body.managerPin))) {
        return NextResponse.json({ error: body.managerPin ? "That manager PIN isn't right." : "Selling past the limit needs a manager's PIN.", requiresPin: true }, { status: 403 });
      }
      overrideLimit = { reason: body.overrideReason };
    }

    let overrideRestrictions: { reason: string } | null = null;
    if (body.restrictionOverrideReason) {
      if (!(await managerApproved(auth, body.managerPin))) {
        return NextResponse.json({ error: body.managerPin ? "That manager PIN isn't right." : "Selling a stay that breaks a rate restriction needs a manager's PIN.", requiresPin: true }, { status: 403 });
      }
      overrideRestrictions = { reason: body.restrictionOverrideReason };
    }

    let groupBookingId: string | null = null;
    if (body.allotmentId) {
      const { data: a } = await auth.service.schema("hotel").from("allotments").select("id,group_booking_id,room_type_code,status").eq("tenant_id", auth.tenant.id).eq("id", body.allotmentId).maybeSingle();
      if (!a || a.status !== "active") return NextResponse.json({ error: "That allotment isn't open." }, { status: 400 });
      if (a.room_type_code !== body.roomTypeCode) return NextResponse.json({ error: "That allotment is for a different room type." }, { status: 400 });
      groupBookingId = (a.group_booking_id as string | null) ?? null;
    }

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-reservation-new",
      endpoint: "/api/hotel/reservations",
      meta: body,
      maxAgeHours: RESERVATION_MAX_AGE_HOURS,
      handler: async (ctx): Promise<OfflineOutcome> => {
    const roomTypes = normalizeRoomTypes(auth.tenant.room_types);
    const make = (o: { limit: { reason: string } | null; roomUnitId: string | null | undefined }) => createReservation(auth.service, {
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      roomTypes,
      pricing: normalizePricingSetup(auth.tenant.pricing_setup),
      today: todayDay(),
      arrivalDay: body.arrivalDay,
      departureDay: body.departureDay,
      roomTypeCode: body.roomTypeCode,
      roomUnitId: o.roomUnitId,
      requestedRoomUnitId: body.requestedRoomUnitId,
      adults: body.adults,
      children: body.children,
      guestId: body.guestId,
      newGuest: body.newGuest ?? null,
      source: body.source,
      marketSegment: body.marketSegment,
      purpose: body.purpose,
      bookingChannel: body.bookingChannel,
      notes: body.notes,
      vip: body.vip,
      travelAgentId: body.travelAgentId,
      allotmentId: body.allotmentId,
      groupBookingId,
      overrideLimit: o.limit,
      ratePlan: body.ratePlan,
      arCustomerId: body.arCustomerId,
      overrideRestrictions,
    });
    let result = await make({ limit: overrideLimit, roomUnitId: body.roomUnitId });
    const flags: string[] = [];
    // Made with no connection: the guest was promised the booking, so it is kept (plan section 6).
    if (!result.ok && ctx.tookOffline && result.code === "room_taken" && body.roomUnitId) {
      const roomCode = result.error.match(/Room (\S+)/)?.[1] ?? "the room";
      result = await make({ limit: overrideLimit, roomUnitId: null });
      if (result.ok) {
        const typeName = roomTypes.find((t) => t.id === body.roomTypeCode)?.name ?? null;
        const free = await suggestFreeRooms(auth.service, { tenantId: auth.tenant.id, roomTypeCode: body.roomTypeCode, arrivalAt: body.arrivalDay, departureAt: body.departureDay, excludeReservationId: result.reservationId });
        flags.push(`Needs a new room: ${roomCode} was taken by a change that reached the server first, so the booking was made without a room. ${free.length ? `Free ${typeName ? `${typeName} ` : ""}rooms: ${free.join(", ")}.` : "No room of this type is free for those nights."}`);
      }
    }
    if (!result.ok && ctx.tookOffline && result.code === "type_full") {
      result = await make({ limit: { reason: "Overbooked: made with no connection, and the room type sold out before it synced." }, roomUnitId: null });
      if (result.ok) flags.push(`Overbooked: ${body.roomTypeCode} was sold out for ${body.arrivalDay} to ${body.departureDay} by the time this booking made offline reached the server. It was kept: move a booking, upgrade or walk a guest.`);
    }
    if (!result.ok) {
      return { refused: result.error, code: result.code ?? undefined, status: result.code ? 409 : 400 };
    }

    let email: { status: string; reason?: string } | null = null;
    if (body.sendEmail !== false) {
      const sent = await sendReservationEmail(auth.service, { tenantId: auth.tenant.id, reservationId: result.reservationId, kind: "confirmation", userId: auth.user.id });
      email = { status: sent.status, reason: sent.reason };
    }
    if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline booking synced");
    const data = { reservationId: result.reservationId, confirmationCode: result.confirmationCode, matchedExistingGuest: result.matchedExistingGuest, grandTotal: result.grandTotal, warnings: result.warnings, email, ...(flags.some((f) => f.startsWith("Overbooked")) ? { overbooked: true } : {}) };
    if (flags.length) return { needsAttention: `${flags.join(" ")} (${result.confirmationCode})`, entityType: "reservation", entityId: result.reservationId, result: data };
    return { ok: true, entityType: "reservation", entityId: result.reservationId, result: data };
      },
    });
    // The booking form offers a manager override on these.
    if (out.body.code === "type_full") out.body.canOverride = true;
    if (out.body.code === "restricted") out.body.canOverrideRestriction = true;
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    console.error("[reservations create]", e);
    return NextResponse.json({ error: "The booking couldn't be made." }, { status: 500 });
  }
}
