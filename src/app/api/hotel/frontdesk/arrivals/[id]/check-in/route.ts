import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { FRONT_DESK_GUEST_SECTIONS } from "@/lib/hms/department-access";
import { assertRoomAssignable } from "@/lib/hms/arrivals-room";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { postBookedStayCharges, verifyManagerPin } from "@/lib/hms/folio";
import { applyDepositsToFolio } from "@/lib/hms/folio-deposits";
import { maybeEmitArrivalAlerts } from "@/lib/hms/arrivals-alerts";
import { mapRoomReadiness } from "@/lib/hms/arrivals-room";
import { getFolioForReservation } from "@/lib/hms/folio";
import { notifyVipArrival } from "@/lib/hms/notification-rules";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { bookingSourceLabel } from "@/lib/hms/front-desk-board";
import { issueStayPinSafely } from "@/lib/hms/room-orders/access";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { needsNewRoomMessage, resyncChannelsAfterOffline, suggestFreeRooms } from "@/lib/hms/offline-stays";
import { CHECKIN_FIELD_LABELS, loadCheckInContext, missingMessage, missingRequired } from "@/lib/hms/checkin-rules";
import { checkInPaymentFields, settleCheckInPayment } from "@/lib/hms/checkin-payment";
import { paymentConfirmationFields } from "@/lib/hms/payment-confirmation-shared";

const BodySchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  /** Kept for older callers; the signed-in user is recorded. */
  checkedInByUserId: z.string().uuid().optional(),
  roomUnitId: z.string().uuid().optional(),
  guestRemarks: z.string().max(2000).optional(),
  managerPin: z.string().optional(),
  /** Payment before check-in (CP-5): money taken in the dialog, or who let the guest in without it. */
  ...checkInPaymentFields,
  ...paymentConfirmationFields,
  /** Details the hotel's check-in rules ask for that the booking did not have, taken at the desk. */
  guestDetails: z
    .object({
      phone: z.string().trim().max(40).optional(),
      email: z.union([z.string().trim().email().max(200), z.literal("")]).optional(),
      address: z.string().trim().max(240).optional(),
      nationality: z.union([z.string().trim().length(2), z.literal("")]).optional(),
      idType: z.enum(["passport", "national_id", "drivers_license"]).optional(),
      idNumber: z.string().trim().max(60).optional(),
      idExpiryDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional(),
    })
    .optional(),
});

type GuestRow = {
  id: string;
  first_name: string;
  last_name: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  nationality: string | null;
  id_type: string | null;
  id_number: string | null;
  id_expiry_date: string | null;
};

/** A check-in made with no connection is accepted for a day: after that the arrival has moved on. */
const CHECK_IN_MAX_AGE_HOURS = 24;

function num(value: string | number) {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : 0;
}

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" }) : "an unknown time";

/**
 * Checks a guest in for their booking. Sent online, or (offline plan OF-7) from a device that had no connection.
 * Clash rules for one that waited on a device (plan section 6):
 *  - the booking was cancelled or already checked in elsewhere: not done, and into Needs attention with both versions
 *  - the room was taken by a change that synced first: the booking keeps its type, loses the room, and the front
 *    desk gets "Needs a new room" with free rooms of the same type
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, FRONT_DESK_GUEST_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    /** Set when check-in waits for guest details the hotel's rules ask for: the dialog shows inputs for them. */
    let missingFields: string[] | null = null;
    /** Set when check-in waits for the money the hotel asks for first: the dialog shows what is due. */
    let paymentDue: Record<string, unknown> | null = null;
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-check-in",
      endpoint: "/api/hotel/frontdesk/arrivals/[id]/check-in",
      meta: body,
      maxAgeHours: CHECK_IN_MAX_AGE_HOURS,
      handler: async (ctx): Promise<OfflineOutcome> => {
        const guestSelect = "id,first_name,last_name,title,tags,phone,email,address,nationality,id_type,id_number,id_expiry_date";

        const { data: reservation, error: resErr } = await auth.service
          .schema("hotel")
          .from("reservations")
          .select(
            `id,confirmation_code,status,arrival_at,departure_at,nights,room_unit_id,room_type_code,total_room_charges,pricing_snapshot,vat_applicable,tax_exempt,settlement_method,vip_flag,source,booking_channel,guest_remarks,checked_in_at,cancelled_at,reservation_guests(is_primary,guests(${guestSelect}))`,
          )
          .eq("tenant_id", auth.tenant.id)
          .eq("id", id)
          .maybeSingle();

        if (resErr || !reservation) return { refused: "Reservation not found.", status: 404 };

        const embeds = reservation.reservation_guests as unknown as {
          is_primary: boolean;
          guests: GuestRow | GuestRow[] | null;
        }[] | null;
        const primary = embeds?.find((e) => e.is_primary) ?? embeds?.[0];
        const rawG = primary?.guests;
        const g = Array.isArray(rawG) ? rawG[0] : rawG;
        const guestName = g
          ? `${g.title?.trim() ? `${g.title.trim()} ` : ""}${g.first_name} ${g.last_name}`.trim()
          : "Guest";

        if (reservation.status !== "confirmed") {
          if (ctx.tookOffline) {
            // Both versions side by side: what this device did, and what the server already had.
            const mine = `This device: checked in ${guestName} at ${when(ctx.offlineAt?.toISOString())}.`;
            let theirs = `Server: the booking is ${String(reservation.status).replace("_", " ")}.`;
            if (reservation.status === "checked_in") {
              let roomCode: string | null = null;
              if (reservation.room_unit_id) {
                const { data: u } = await auth.service.schema("hotel").from("room_units").select("room_code").eq("id", reservation.room_unit_id).maybeSingle();
                roomCode = (u?.room_code as string | undefined) ?? null;
              }
              theirs = `Server: already checked in${roomCode ? ` to room ${roomCode}` : ""} at ${when(reservation.checked_in_at as string | null)} from another desk.`;
            } else if (reservation.status === "cancelled") {
              theirs = `Server: the booking was cancelled${reservation.cancelled_at ? ` at ${when(reservation.cancelled_at as string)}` : ""}.`;
            }
            return { refused: `Check-in not saved for ${guestName} (${reservation.confirmation_code}). ${mine} ${theirs} Check which is right with the guest.`, code: "conflict", status: 409 };
          }
          return { refused: `Cannot check in reservation with status "${reservation.status}".`, status: 400 };
        }

        const roomUnitId = body.roomUnitId ?? reservation.room_unit_id;
        if (!roomUnitId) return { refused: "Assign a room before check-in.", status: 400 };

        const { data: unit, error: unitErr } = await auth.service
          .schema("hotel")
          .from("room_units")
          .select("id,room_code,floor,room_type_code,status")
          .eq("tenant_id", auth.tenant.id)
          .eq("id", roomUnitId)
          .maybeSingle();

        if (unitErr || !unit) return { refused: "Room not found.", status: 400 };

        const { data: blocking } = await auth.service
          .schema("hotel")
          .from("reservations")
          .select("id")
          .eq("tenant_id", auth.tenant.id)
          .eq("room_unit_id", unit.id)
          .eq("status", "checked_in")
          .neq("id", id)
          .limit(1)
          .maybeSingle();

        const { data: hk } = await auth.service
          .schema("hotel")
          .from("housekeeping_tasks")
          .select("status")
          .eq("tenant_id", auth.tenant.id)
          .eq("room_unit_id", unit.id)
          .maybeSingle();

        const check = assertRoomAssignable(unit, hk?.status as string | undefined);
        const flags: string[] = [];

        // Room taken while this waited on the device: keep the booking, clear the room, suggest others.
        if (ctx.tookOffline && (blocking || (!check.ok && !check.requiresOverride))) {
          await auth.service
            .schema("hotel")
            .from("reservations")
            .update({ room_unit_id: null })
            .eq("tenant_id", auth.tenant.id)
            .eq("id", id);
          const typeName = normalizeRoomTypes(auth.tenant.room_types).find((t) => t.id === reservation.room_type_code)?.name ?? null;
          const suggestions = await suggestFreeRooms(auth.service, {
            tenantId: auth.tenant.id,
            roomTypeCode: reservation.room_type_code,
            arrivalAt: new Date().toISOString(),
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
            after: { room_unit_id: null, reason: "offline_room_taken", wanted_room: unit.room_code },
          });
          return {
            needsAttention: needsNewRoomMessage({
              guestName,
              roomCode: unit.room_code,
              did: "the check-in made on this device was not completed.",
              suggestions,
              typeName,
            }),
            entityType: "reservation",
            entityId: id,
            result: { roomCleared: true, suggestions, needsNewRoom: true },
          };
        }

        if (blocking) return { refused: "Room is already occupied.", status: 400 };

        if (!check.ok) {
          if (check.requiresOverride) {
            if (ctx.tookOffline) {
              // The guest was given the room while offline: the check-in stands, and it is flagged.
              flags.push(`Room ${unit.room_code} was not marked ready when this check-in synced (${check.message}). Check the room with housekeeping.`);
            } else {
              const allowed = await verifyManagerPin(auth.service, auth.tenant.id, body.managerPin, auth.role);
              if (!allowed) return { refused: check.message, code: "requires_pin", status: 403 };
            }
          } else {
            return { refused: check.message, status: 400 };
          }
        }

        // The hotel's check-in form rules: details the booking lacks are taken now. Online, check-in waits for
        // them; a check-in that already happened on a device with no connection stands and is flagged.
        if (g) {
          const d = body.guestDetails ?? {};
          const patch: Record<string, string | null> = {};
          if (d.phone) patch.phone = d.phone;
          if (d.email) patch.email = d.email;
          if (d.address) patch.address = d.address;
          if (d.nationality) patch.nationality = d.nationality.toUpperCase();
          if (d.idType) patch.id_type = d.idType;
          if (d.idNumber) patch.id_number = d.idNumber;
          if (d.idExpiryDate) patch.id_expiry_date = d.idExpiryDate;
          const merged = { ...g, ...patch } as GuestRow;
          const { rules, hotelCountry } = await loadCheckInContext(auth.service, auth.tenant.id);
          const missing = missingRequired(
            rules,
            {
              phone: merged.phone,
              email: merged.email,
              address: merged.address,
              nationality: merged.nationality,
              idType: merged.id_type,
              idNumber: merged.id_number,
              idExpiryDate: merged.id_expiry_date,
            },
            { hotelCountry, channel: "desk" },
          );
          if (missing.length && !ctx.tookOffline) {
            missingFields = missing;
            return { refused: missingMessage(missing) ?? "Some guest details are missing.", code: "missing_details", status: 400 };
          }
          if (Object.keys(patch).length) {
            const { error: gErr } = await auth.service.schema("hotel").from("guests").update(patch).eq("tenant_id", auth.tenant.id).eq("id", g.id);
            if (gErr) throw new Error(gErr.message);
          }
          if (missing.length) {
            flags.push(`${guestName} was checked in on a device with no connection, still missing: ${missing.map((f) => CHECKIN_FIELD_LABELS[f].toLowerCase()).join(", ")}. Take these from the guest.`);
          }
        }

        // Payment before check-in (CP-5): what the hotel asks for must be paid, or someone allowed lets them in.
        const settled = await settleCheckInPayment({
          service: auth.service,
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          signedInRole: auth.role,
          reservation,
          payment: body.checkInPayment,
          approvalPin: body.approvalPin,
          overrideReason: body.overrideReason,
          overridePayment: body.overridePayment,
          tookOffline: ctx.tookOffline,
          confirm: {
            reservationId: reservation.id,
            guestName,
            roomCode: unit.room_code as string,
            confirmationCode: reservation.confirmation_code as string,
            paymentConfirmationId: body.paymentConfirmationId,
            confirmationFallback: body.confirmationFallback,
            fallbackPin: body.fallbackPin,
          },
        });
        if (!settled.ok) {
          paymentDue = {
            due: settled.due,
            requiresApproval: settled.requiresApproval,
            reasonRequired: settled.reasonRequired,
            ...(settled.confirmation ? { confirmation: settled.confirmation } : {}),
          };
          return { refused: settled.error, code: settled.code, status: settled.status };
        }
        if (settled.flag) flags.push(settled.flag);

        // Made offline: the guest arrived when the device says, not when it synced.
        const nowIso = (ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt : new Date()).toISOString();
        const remarks = body.guestRemarks !== undefined ? body.guestRemarks : reservation.guest_remarks;

        const { data: updated, error: updateErr } = await auth.service
          .schema("hotel")
          .from("reservations")
          .update({
            status: "checked_in",
            checked_in_at: nowIso,
            // The signed-in person, never the id the browser sent.
            checked_in_by_staff_id: auth.user.id,
            room_unit_id: unit.id,
            room_type_code: unit.room_type_code,
            guest_remarks: remarks ?? null,
          })
          .eq("tenant_id", auth.tenant.id)
          .eq("id", id)
          // Two desks at once: only the first one to get here checks the guest in.
          .eq("status", "confirmed")
          .select("id");

        if (updateErr) throw new Error(updateErr.message);
        if (!updated?.length) return { refused: "This booking was checked in or changed from another desk a moment ago. Refresh to see it.", code: "conflict", status: 409 };

        await auth.service
          .schema("hotel")
          .from("room_units")
          .update({ status: "occupied" })
          .eq("id", unit.id)
          .eq("tenant_id", auth.tenant.id);

        // In-room ordering: the stay's PIN and "My stay" link, shown once here and never stored in plain text.
        const roomOrder = await issueStayPinSafely(auth.service, { tenantId: auth.tenant.id, reservationId: id }, "arrivals check-in");

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "check_in",
          entityType: "reservation",
          entityId: id,
          after: { confirmation_code: reservation.confirmation_code, room_code: unit.room_code, ...(ctx.tookOffline ? { taken_offline: true } : {}) },
        });

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "check_in",
          entityType: "room_unit",
          entityId: unit.id,
          after: { room_code: unit.room_code, status: "occupied" },
        });

        const totalCharges = num(reservation.total_room_charges);
        const { data: existingLines } = await auth.service
          .schema("hotel")
          .from("folio_transactions")
          .select("id,kind")
          .eq("tenant_id", auth.tenant.id)
          .eq("reservation_id", id)
          .eq("kind", "charge")
          .limit(1);

        if (!existingLines?.length) {
          await postBookedStayCharges(auth.service, {
            tenantId: auth.tenant.id,
            reservationId: id,
            reservation,
            pricing: normalizePricingSetup(auth.tenant.pricing_setup),
            postedBy: auth.user.id,
          });
        }

        // Deposits taken before arrival now pay towards the bill.
        const deposits = await applyDepositsToFolio(auth.service, {
          tenantId: auth.tenant.id,
          reservationId: id,
          userId: auth.user.id,
          currency: normalizePricingSetup(auth.tenant.pricing_setup).currency,
        });
        if (deposits.applied > 0) {
          await writeAuditLog({
            tenantId: auth.tenant.id,
            actorUserId: auth.user.id,
            action: "deposits_moved_to_bill",
            entityType: "reservation",
            entityId: id,
            after: deposits,
          });
        }

        if (reservation.vip_flag) {
          await notifyVipArrival({ tenantId: auth.tenant.id, guestName, roomCode: unit.room_code, entityId: id });
        }

        const currency = normalizePricingSetup(auth.tenant.pricing_setup).currency;
        const folio = await getFolioForReservation(auth.service, auth.tenant.id, id, {
          settlementMethod: reservation.settlement_method,
          totalRoomCharges: totalCharges,
          status: "checked_in",
        });
        await maybeEmitArrivalAlerts({
          supabase: auth.service,
          tenantId: auth.tenant.id,
          reservationId: id,
          guestName,
          confirmationCode: reservation.confirmation_code,
          status: "checked_in",
          arrivalAt: reservation.arrival_at,
          roomCode: unit.room_code,
          roomReadiness: mapRoomReadiness(unit.status, hk?.status as string | undefined),
          paymentStatus: folio.displayStatus,
          balance: folio.balance,
          currency,
        });

        if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline check-in synced");

        const result = {
          confirmationCode: reservation.confirmation_code,
          roomCode: unit.room_code,
          bookingSourceLabel: bookingSourceLabel({ source: reservation.source, booking_channel: reservation.booking_channel }),
          roomOrderPin: roomOrder?.pin,
          roomOrderLinkToken: roomOrder?.linkToken,
        };
        if (flags.length) return { needsAttention: flags.join(" "), entityType: "reservation", entityId: id, result };
        return { ok: true, entityType: "reservation", entityId: id, result };
      },
    });
    // Older answers carried requiresPin: kept for the room step of the check-in dialog.
    if (out.body.code === "requires_pin") out.body.requiresPin = true;
    if (out.body.code === "missing_details" && missingFields) out.body.missing = missingFields;
    if ((out.body.code === "payment_due" || out.body.code === "awaiting_confirmation") && paymentDue) Object.assign(out.body, paymentDue);
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[arrivals check-in]", e);
    return NextResponse.json({ error: "Check-in failed." }, { status: 500 });
  }
}
