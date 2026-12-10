import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { FRONT_DESK_GUEST_SECTIONS } from "@/lib/hms/department-access";
import { assignReservationToRoom } from "@/lib/hms/rooms-ops";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { verifyManagerPin } from "@/lib/hms/folio";
import { getRoomsCapabilities } from "@/lib/hms/rooms-rbac";
import { findFreeRooms } from "@/lib/hms/reservation-availability";
import { normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { needsNewRoomMessage, resyncChannelsAfterOffline, suggestFreeRooms } from "@/lib/hms/offline-stays";

const BodySchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  roomUnitId: z.string().uuid().nullable(),
  managerPin: z.string().optional(),
});

/** A room picked with no connection is accepted for a day. */
const ASSIGN_MAX_AGE_HOURS = 24;

type Body = z.infer<typeof BodySchema>;
type Auth = Exclude<Awaited<ReturnType<typeof requireHotelApiSection>>, { error: string }>;
type Ctx = { tookOffline: boolean };

/**
 * Puts a booking in a room, or takes it out of one. PATCH is the original online call; POST is the same,
 * and can wait on a device with no connection (offline plan OF-7). For one that waited, a room taken by a
 * change that synced first leaves the booking without a room and tells the front desk "Needs a new room",
 * with free rooms of the same type.
 */
async function assign(id: string, body: Body, auth: Auth, ctx: Ctx): Promise<OfflineOutcome> {
  const { data: reservation, error: resErr } = await auth.service
    .schema("hotel")
    .from("reservations")
    .select("id,confirmation_code,room_unit_id,status,room_type_code,arrival_at,departure_at,reservation_guests(is_primary,guests(first_name,last_name))")
    .eq("tenant_id", auth.tenant.id)
    .eq("id", id)
    .maybeSingle();

  if (resErr || !reservation) return { refused: "Reservation not found.", status: 404 };

  if (!["confirmed", "checked_in"].includes(reservation.status)) {
    if (ctx.tookOffline) {
      return {
        refused: `Room not changed for ${reservation.confirmation_code}: the booking is ${String(reservation.status).replace("_", " ")} on the server now.`,
        code: "conflict",
        status: 409,
      };
    }
    return { refused: "Room can only be assigned to confirmed or in-house stays.", status: 400 };
  }

  // Waited on a device: was the room taken by someone else's change in the meantime?
  if (ctx.tookOffline && body.roomUnitId && body.roomUnitId !== reservation.room_unit_id) {
    const { data: unit } = await auth.service.schema("hotel").from("room_units").select("id,room_code").eq("tenant_id", auth.tenant.id).eq("id", body.roomUnitId).maybeSingle();
    if (unit) {
      const from = String(reservation.status === "checked_in" ? new Date().toISOString() : reservation.arrival_at).slice(0, 10);
      let to = String(reservation.departure_at).slice(0, 10);
      if (to <= from) to = new Date(Date.parse(`${from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const free = await findFreeRooms(auth.service, { tenantId: auth.tenant.id, fromDay: from, toDay: to, excludeReservationId: id });
      const { data: occupant } = await auth.service
        .schema("hotel")
        .from("reservations")
        .select("id")
        .eq("tenant_id", auth.tenant.id)
        .eq("room_unit_id", unit.id)
        .eq("status", "checked_in")
        .neq("id", id)
        .limit(1)
        .maybeSingle();
      if (occupant || !free.some((r) => r.id === unit.id)) {
        type G = { first_name: string; last_name: string };
        const links = (reservation.reservation_guests ?? []) as unknown as { is_primary: boolean; guests: G | G[] | null }[];
        const pick = links.find((l) => l.is_primary) ?? links[0];
        const g = Array.isArray(pick?.guests) ? pick?.guests[0] : pick?.guests;
        const guestName = g ? `${g.first_name} ${g.last_name}`.trim() : reservation.confirmation_code;
        const inHouse = reservation.status === "checked_in";
        // An arrival loses the room; a guest in the house stays where they are.
        if (!inHouse && reservation.room_unit_id) {
          await auth.service.schema("hotel").from("reservations").update({ room_unit_id: null }).eq("tenant_id", auth.tenant.id).eq("id", id);
        }
        const typeName = normalizeRoomTypes(auth.tenant.room_types).find((t) => t.id === reservation.room_type_code)?.name ?? null;
        const suggestions = await suggestFreeRooms(auth.service, {
          tenantId: auth.tenant.id,
          roomTypeCode: reservation.room_type_code,
          arrivalAt: inHouse ? new Date().toISOString() : reservation.arrival_at,
          departureAt: reservation.departure_at,
          excludeReservationId: id,
        });
        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "room_unassigned",
          entityType: "reservation",
          entityId: id,
          before: { room_unit_id: reservation.room_unit_id },
          after: { room_unit_id: inHouse ? reservation.room_unit_id : null, reason: "offline_room_taken", wanted_room: unit.room_code },
        });
        return {
          needsAttention: needsNewRoomMessage({
            guestName,
            roomCode: unit.room_code as string,
            did: inHouse ? "the move made on this device was not done and the guest is still in their old room." : "the room picked on this device was not given.",
            suggestions,
            typeName,
          }),
          entityType: "reservation",
          entityId: id,
          result: { roomCleared: !inHouse, suggestions, needsNewRoom: true },
        };
      }
    }
  }

  const caps = getRoomsCapabilities(auth.role);
  let result = await assignReservationToRoom({
    supabase: auth.service,
    tenantId: auth.tenant.id,
    reservationId: id,
    roomUnitId: body.roomUnitId,
    allowDirtyOverride: caps.canOverrideDirty || ctx.tookOffline,
    allowBlockOverride: caps.canOverrideBlock,
  });

  if (!result.ok && result.requiresPin) {
    const allowed = await verifyManagerPin(auth.service, auth.tenant.id, body.managerPin, auth.role);
    if (!allowed) return { refused: result.error, code: "requires_pin", status: 403 };
    result = await assignReservationToRoom({
      supabase: auth.service,
      tenantId: auth.tenant.id,
      reservationId: id,
      roomUnitId: body.roomUnitId,
      allowDirtyOverride: true,
      allowBlockOverride: true,
    });
  }
  if (!result.ok) return { refused: result.error, status: 400 };

  const roomCode = "roomCode" in result ? (result.roomCode ?? null) : null;
  await writeAuditLog({
    tenantId: auth.tenant.id,
    actorUserId: auth.user.id,
    action: body.roomUnitId ? "room_assigned" : "room_unassigned",
    entityType: "reservation",
    entityId: id,
    before: { room_unit_id: reservation.room_unit_id },
    after: { room_unit_id: body.roomUnitId, room_code: roomCode, ...(ctx.tookOffline ? { taken_offline: true } : {}) },
  });
  if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline room assignment synced");
  return { ok: true, entityType: "reservation", entityId: id, result: { roomCode } };
}

function respond(o: { status: number; body: Record<string, unknown> }) {
  if (o.body.code === "requires_pin") o.body.requiresPin = true;
  return NextResponse.json(o.body, { status: o.status });
}

function failed(e: unknown) {
  if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
  console.error("[assign-room]", e);
  return NextResponse.json({ error: "Assignment failed." }, { status: 500 });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, FRONT_DESK_GUEST_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const o = await assign(id, body, auth, { tookOffline: false });
    if ("refused" in o) return respond({ status: o.status ?? 400, body: { error: o.refused, ...(o.code ? { code: o.code } : {}) } });
    const roomCode = "result" in o ? (o.result?.roomCode ?? null) : null;
    return NextResponse.json({ ok: true, roomCode });
  } catch (e) {
    return failed(e);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, FRONT_DESK_GUEST_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-assign-room",
      endpoint: "/api/hotel/frontdesk/arrivals/[id]/assign-room",
      meta: body,
      maxAgeHours: ASSIGN_MAX_AGE_HOURS,
      handler: (ctx) => assign(id, body, auth, ctx),
    });
    return respond(out);
  } catch (e) {
    return failed(e);
  }
}
