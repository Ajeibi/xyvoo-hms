import { NextResponse } from "next/server";
import { z } from "zod";
import { managerApproved, requireReservationsApi, todayDay } from "@/lib/hms/reservations-api";
import { changeReservation, describeChange } from "@/lib/hms/reservation-changes";
import { sendReservationEmail } from "@/lib/hms/reservation-emails";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { resyncChannelsAfterOffline, suggestFreeRooms } from "@/lib/hms/offline-stays";

/**
 * POST /api/hotel/reservations/:id/change — move a booking that hasn't arrived to other dates or
 * another room (the calendar, the booking page). `preview` only checks and prices it.
 * A room type that is full is refused unless a manager overrides it (their PIN, or an admin).
 * Offline (plan OF-7): a change made with no connection is kept when it syncs. A full room type by then
 * marks it "Overbooked"; its new room taken by then leaves it without a room. Both go to Needs attention.
 */

/** A change made with no connection is accepted for three days. */
const CHANGE_MAX_AGE_HOURS = 72;

const Body = offlineMetaSchema.extend({
  slug: z.string().min(1),
  arrivalDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  departureDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  roomUnitId: z.string().uuid().nullable().optional(),
  preview: z.boolean().optional(),
  sendEmail: z.boolean().optional(),
  overrideReason: z.string().trim().max(300).optional(),
  managerPin: z.string().optional(),
  restrictionOverrideReason: z.string().trim().max(300).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireReservationsApi(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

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
        return NextResponse.json({ error: body.managerPin ? "That manager PIN isn't right." : "Moving a booking onto dates that break a rate restriction needs a manager's PIN.", requiresPin: true }, { status: 403 });
      }
      overrideRestrictions = { reason: body.restrictionOverrideReason };
    }

    const run = async (ctx: { tookOffline: boolean }): Promise<OfflineOutcome> => {
    const make = (o: { limit: { reason: string } | null; roomUnitId: string | null | undefined }) => changeReservation(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: id,
      userId: auth.user.id,
      change: { arrivalDay: body.arrivalDay, departureDay: body.departureDay, roomUnitId: o.roomUnitId },
      roomTypes: normalizeRoomTypes(auth.tenant.room_types),
      pricing: normalizePricingSetup(auth.tenant.pricing_setup),
      today: todayDay(),
      preview: body.preview,
      overrideLimit: o.limit,
      overrideRestrictions,
    });
    let result = await make({ limit: overrideLimit, roomUnitId: body.roomUnitId });
    const flags: string[] = [];
    if (!result.ok && ctx.tookOffline && result.code === "room_taken" && body.roomUnitId) {
      const roomCode = result.error.match(/Room (\S+)/)?.[1] ?? "the room";
      result = await make({ limit: overrideLimit, roomUnitId: null });
      if (result.ok) {
        const free = await suggestFreeRooms(auth.service, { tenantId: auth.tenant.id, roomTypeCode: null, arrivalAt: `${result.plan.arrivalDay ?? body.arrivalDay ?? ""}`, departureAt: `${result.plan.departureDay ?? body.departureDay ?? ""}`, excludeReservationId: id });
        flags.push(`Needs a new room: ${roomCode} was taken by a change that reached the server first, so the booking was changed without a room. ${free.length ? `Free rooms: ${free.join(", ")}.` : "No room is free for those nights."}`);
      }
    }
    if (!result.ok && ctx.tookOffline && result.code === "type_full") {
      result = await make({ limit: { reason: "Overbooked: changed with no connection, and the room type sold out before it synced." }, roomUnitId: body.roomUnitId });
      if (result.ok) flags.push("Overbooked: the room type was sold out for the new dates by the time this change made offline reached the server. It was kept: move a booking, upgrade or walk a guest.");
    }

    if (!result.ok) {
      const status = result.code === "not_found" ? 404 : result.code === "room_taken" || result.code === "type_full" || result.code === "restricted" ? 409 : 400;
      return { refused: result.error, code: result.code ?? undefined, status };
    }

    const summary = describeChange(result);
    const payload = {
      ok: true,
      changes: summary,
      nights: result.plan.nights,
      oldTotal: result.plan.oldTotalRoom,
      newTotal: result.plan.newTotalRoom,
      roomCode: result.after.roomCode,
      restrictions: result.plan.restrictions,
    };
    if (body.preview) return { ok: true, entityType: "reservation", entityId: id, result: payload };

    let email: { status: string; reason?: string } | null = null;
    if (body.sendEmail !== false && result.plan.datesChanged) {
      const sent = await sendReservationEmail(auth.service, { tenantId: auth.tenant.id, reservationId: id, kind: "change", userId: auth.user.id, changes: summary });
      email = { status: sent.status, reason: sent.reason };
    }
    if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline booking change synced");
    const data = { ...payload, email };
    if (flags.length) return { needsAttention: flags.join(" "), entityType: "reservation", entityId: id, result: data };
    return { ok: true, entityType: "reservation", entityId: id, result: data };
    };

    // A preview only checks and prices: never stored, never queued.
    if (body.preview) {
      const o = await run({ tookOffline: false });
      if ("refused" in o) return NextResponse.json({ error: o.refused, code: o.code ?? null, canOverride: o.code === "type_full", canOverrideRestriction: o.code === "restricted" }, { status: o.status ?? 400 });
      return NextResponse.json("result" in o ? o.result : { ok: true });
    }
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-reservation-change",
      endpoint: "/api/hotel/reservations/[id]/change",
      meta: body,
      maxAgeHours: CHANGE_MAX_AGE_HOURS,
      handler: run,
    });
    if (out.body.code === "type_full") out.body.canOverride = true;
    if (out.body.code === "restricted") out.body.canOverrideRestriction = true;
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    console.error("[reservations change]", e);
    return NextResponse.json({ error: "The booking couldn't be changed." }, { status: 500 });
  }
}
