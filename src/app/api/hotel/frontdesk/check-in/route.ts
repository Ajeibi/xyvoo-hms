import { NextResponse } from "next/server";
import { applyDepositsToFolio, snapshotDeposit } from "@/lib/hms/folio-deposits";
import { setStayAgent } from "@/lib/hms/folio-commission";
import { findExistingGuest } from "@/lib/hms/guest-match";
import { z } from "zod";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { mapRoomReadiness } from "@/lib/hms/arrivals-room";
import { countingToday, dayOf, roomHeldUntil } from "@/lib/hms/reservation-availability-shared";
import { postWalkInFolioBundle } from "@/lib/hms/folio";
import { issueStayPinSafely } from "@/lib/hms/room-orders/access";
import { setGuestTag } from "@/lib/hms/guest-management";
import { heldDiscountFor, resolveDiscountApprover } from "@/lib/hms/discount-approval";
import { findUsableDiscountPackage, getCheckInDiscountThreshold } from "@/lib/hms/discount-packages";
import { assertBookingOptionAllowed } from "@/lib/hms/booking-options";
import { postingDate } from "@/lib/hms/business-date";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { tellManager } from "@/lib/hms/manager/notices";
import { verifyManagerPin } from "@/lib/hms/folio";
import { readHotelMembership } from "@/lib/hms/membership-role";
import { fetchCheckInStaffOptions } from "@/lib/hms/check-in-staff-options";
import { notifyReservationCreated, notifyVipArrival, notifyWalkInCheckIn } from "@/lib/hms/notification-rules";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { rateBookFor } from "@/lib/hms/rates/book";
import { stayRates } from "@/lib/hms/rates/stay-rates";
import { isMinorOn } from "@/lib/hms/guest-age";
import { checkinAmountDue, loadCheckInContext, loadCheckInPaymentRules, missingMessage, missingRequired } from "@/lib/hms/checkin-rules";
import { decideCheckInPayment, depositsPaidFor, recordCheckInPayment, refusalBody, type PaymentDecision } from "@/lib/hms/checkin-payment";
import { guestTitleFromPayload, NATIONAL_ID_ID_EXPIRY_PLACEHOLDER, resolveGuestIdExpiry, walkInCheckInPayloadSchema } from "@/lib/hms/walk-in-check-in-payload";
import type { AccompanyingAdultGuest, MinorGuest, WalkInCheckInPayload } from "@/lib/hms/walk-in-check-in-payload";
import {
  assertWithinRoomTypeOccupancy,
  calendarNightsBetween,
  computeWalkInRoomPricing,
  nightlyBarBeforeDiscount,
} from "@/lib/hms/walk-in-pricing";

function uniqueCode(prefix: string) {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${stamp}${rand}`;
}

function toUtcIso(date: string, time: string) {
  return `${date}T${time}:00.000Z`;
}

function buildChildrenJson(children: number, infants: number): unknown[] {
  const rows: unknown[] = [];
  for (let i = 0; i < children; i += 1) rows.push({ type: "child" });
  for (let i = 0; i < infants; i += 1) rows.push({ type: "infant" });
  return rows;
}

type GuestInsertContact = { phone: string; email: string };

async function insertGuestProfile(
  service: ReturnType<typeof createServerSupabaseClient>,
  tenantId: string,
  fields: {
    title: string | null;
    firstName: string;
    lastName: string;
    nationality: string;
    idType: "passport" | "national_id" | "drivers_license";
    idNumber: string;
    idExpiryDate: string;
    dateOfBirth: string;
    phone: string;
    email: string;
    address?: string | null;
  },
) {
  const { data: guest, error } = await service
    .schema("hotel")
    .from("guests")
    .insert({
      tenant_id: tenantId,
      title: fields.title,
      first_name: fields.firstName,
      last_name: fields.lastName,
      nationality: fields.nationality.toUpperCase(),
      id_type: fields.idType,
      id_number: fields.idNumber,
      id_expiry_date: fields.idExpiryDate,
      date_of_birth: fields.dateOfBirth,
      gender: "unspecified",
      phone: fields.phone,
      email: fields.email,
      address: fields.address?.trim() || null,
      whatsapp: null,
      preferred_channel: "phone",
    })
    .select("id")
    .single();
  return { guest, error };
}

function primaryGuestFields(parsed: WalkInCheckInPayload) {
  return {
    title: guestTitleFromPayload(parsed.title),
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    nationality: parsed.nationality,
    idType: parsed.idType,
    idNumber: parsed.idNumber,
    idExpiryDate: resolveGuestIdExpiry(parsed.idType, parsed.idExpiryDate),
    dateOfBirth: parsed.dateOfBirth,
    phone: parsed.phone,
    email: parsed.email,
    address: parsed.address ?? null,
  };
}

function accompanyingAdultFields(g: AccompanyingAdultGuest, contact: GuestInsertContact) {
  return {
    title: guestTitleFromPayload(g.title ?? null),
    firstName: g.firstName.trim(),
    lastName: g.lastName.trim(),
    nationality: g.nationality,
    idType: g.idType,
    idNumber: g.idNumber.trim(),
    idExpiryDate: resolveGuestIdExpiry(g.idType, g.idExpiryDate),
    dateOfBirth: g.dateOfBirth,
    phone: g.phone?.trim() || contact.phone,
    email: g.email?.trim() || contact.email,
  };
}

function minorGuestFields(g: MinorGuest, contact: GuestInsertContact, kind: "child" | "infant") {
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return {
    title: null,
    firstName: g.firstName.trim(),
    lastName: g.lastName.trim(),
    nationality: (g.nationality ?? "NG").toUpperCase(),
    idType: "national_id" as const,
    idNumber: `${kind.toUpperCase()}-${suffix}`,
    idExpiryDate: NATIONAL_ID_ID_EXPIRY_PLACEHOLDER,
    dateOfBirth: g.dateOfBirth,
    phone: contact.phone,
    email: contact.email,
  };
}

export async function POST(req: Request) {
  try {
    const parsed = walkInCheckInPayloadSchema.parse(await req.json());
    // Walk-in check-in is for the front desk and reservations (and owners/admins), signed in as themselves.
    const auth = await requireHotelApiSection(parsed.slug, ["frontdesk", "reservations"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { user, tenant } = auth;

    // Who checked the guest in is the signed-in person, whatever the browser sent.
    if (parsed.checkInNow) parsed.checkedInByUserId = user.id;

    // The hotel's check-in form rules decide which of the main guest's details are needed to check in.
    // A booking made ahead may leave them out: they are asked for when the guest arrives.
    if (parsed.checkInNow) {
      const { rules, hotelCountry } = await loadCheckInContext(auth.service, tenant.id);
      const missing = missingRequired(
        rules,
        {
          phone: parsed.phone,
          email: parsed.email,
          address: parsed.address,
          nationality: parsed.nationality,
          idType: parsed.idType,
          idNumber: parsed.idNumber,
          idExpiryDate: parsed.idExpiryDate,
        },
        { hotelCountry, channel: "desk" },
      );
      if (missing.length) return NextResponse.json({ error: missingMessage(missing), code: "missing_details", missing }, { status: 400 });
    }

    const roomTypes = normalizeRoomTypes(tenant.room_types);
    const pricing = normalizePricingSetup(tenant.pricing_setup);
    const service = auth.service;

    // Source and market segment: a built-in value or one of the hotel's own that is switched on. A stay that
    // already holds a value (even a custom one since switched off) may keep it.
    {
      const held = parsed.reservationId
        ? (
            await service
              .schema("hotel")
              .from("reservations")
              .select("source,market_segment")
              .eq("tenant_id", tenant.id)
              .eq("id", parsed.reservationId)
              .maybeSingle()
          ).data
        : null;
      const optionError =
        (await assertBookingOptionAllowed(service, tenant.id, "source", parsed.source, held?.source as string | undefined)) ??
        (await assertBookingOptionAllowed(service, tenant.id, "segment", parsed.marketSegment, held?.market_segment as string | undefined));
      if (optionError) return NextResponse.json({ error: optionError }, { status: 400 });
    }

    // Discount. A code from the hotel's list sets the percent and nights itself (the browser's numbers are
    // ignored). A typed percent above the hotel's limit needs a manager: an owner/admin signed in, or the PIN.
    let discountPackageCode: string | null = null;
    let newDiscountApproval: { via: "admin" | "manager_pin"; percent: number; scope: string; approverId: string } | null = null;
    const codeTyped = parsed.discountCode?.trim();
    // A booking reopened with its code already on it keeps that code and the discount it was given, even if the
    // code has expired or been switched off since: the guest was promised it when the booking was made.
    const heldDiscount = codeTyped && parsed.reservationId
      ? (
          await service
            .schema("hotel")
            .from("reservations")
            .select("discount_package_code,pricing_snapshot")
            .eq("tenant_id", tenant.id)
            .eq("id", parsed.reservationId)
            .maybeSingle()
        ).data
      : null;
    const held = codeTyped ? heldDiscountFor(codeTyped, heldDiscount) : null;
    if (held) {
      parsed.discountPercent = held.percent;
      parsed.discountScope = held.scope as typeof parsed.discountScope;
      discountPackageCode = held.code;
    } else if (codeTyped) {
      const found = await findUsableDiscountPackage(service, tenant.id, codeTyped, await postingDate(service, tenant.id));
      if (!found.ok) return NextResponse.json({ error: found.error }, { status: 400 });
      parsed.discountPercent = found.pkg.percent;
      parsed.discountScope = found.pkg.scope;
      discountPackageCode = found.pkg.code;
    } else if (parsed.discountPercent > 0 && parsed.discountScope !== "none") {
      const threshold = await getCheckInDiscountThreshold(service, tenant.id);
      if (parsed.discountPercent > threshold) {
        // A booking that already carries this exact discount was approved when it was made.
        let unchanged = false;
        if (parsed.reservationId) {
          const { data: prev } = await service
            .schema("hotel")
            .from("reservations")
            .select("pricing_snapshot")
            .eq("tenant_id", tenant.id)
            .eq("id", parsed.reservationId)
            .maybeSingle();
          const snap = (prev?.pricing_snapshot ?? {}) as { discountPercent?: number; discountScope?: string };
          unchanged = Number(snap.discountPercent) === parsed.discountPercent && snap.discountScope === parsed.discountScope;
        }
        if (!unchanged) {
          const membership = await readHotelMembership(service, tenant.id, user.id);
          const role = membership?.role ?? "";
          const pin = parsed.managerPin?.trim() || undefined;
          if (!(await verifyManagerPin(service, tenant.id, pin, role))) {
            return NextResponse.json(
              {
                error: pin
                  ? "That manager PIN isn't right."
                  : `A discount above ${threshold}% needs a manager's approval. Ask an owner or admin to sign in, or enter the manager PIN.`,
                requiresManagerApproval: true,
              },
              { status: 403 },
            );
          }
          // A signed-in owner or admin approves for themselves. With the shared PIN the desk says which manager
          // approved, and that person must be an owner or admin of this hotel.
          const signedInIsAdmin = isAdminLikeRole(role);
          const approval = resolveDiscountApprover({
            signedInUserId: user.id,
            signedInIsAdmin,
            chosenApproverId: parsed.discountApprovedBy,
            managers: signedInIsAdmin ? [] : (await fetchCheckInStaffOptions(service, tenant.id)).map((m) => ({ userId: m.userId, isAdmin: isAdminLikeRole(m.role) })),
          });
          if (!approval.ok) return NextResponse.json({ error: approval.error, requiresManagerApproval: true }, { status: 403 });
          const approverId = approval.approverId;
          newDiscountApproval = { via: isAdminLikeRole(role) ? "admin" : "manager_pin", percent: parsed.discountPercent, scope: parsed.discountScope, approverId };
        }
      }
    }

    // A guest can't be checked in without a room. A booking saved for later may leave it blank.
    if (parsed.checkInNow && !parsed.roomCode?.trim()) {
      return NextResponse.json({ error: "Assign a room before check-in." }, { status: 400 });
    }

    let roomUnitId: string | null = null;
    /** Set when the desk chose to check in although the room wasn't clean. */
    let roomNotReady: "dirty" | "cleaning" | null = null;
    let roomTypeCode = parsed.roomTypeCode;

    if (parsed.roomCode?.trim()) {
      const { data: unit, error: unitError } = await service
        .schema("hotel")
        .from("room_units")
        .select("id,room_type_code,status")
        .eq("tenant_id", tenant.id)
        .eq("room_code", parsed.roomCode.trim())
        .maybeSingle();

      if (unitError || !unit) {
        return NextResponse.json({ error: "Room not found." }, { status: 400 });
      }
      if (unit.status === "out_of_order" || unit.status === "maintenance") {
        return NextResponse.json({ error: "Room is not available for check-in." }, { status: 400 });
      }

      const { data: blocking } = await service
        .schema("hotel")
        .from("reservations")
        .select("id")
        .eq("tenant_id", tenant.id)
        .eq("room_unit_id", unit.id)
        .eq("status", "checked_in")
        .maybeSingle();

      if (blocking) {
        return NextResponse.json({ error: "Room is already occupied." }, { status: 400 });
      }

      // Not clean yet: the desk is asked before a guest is sent up. Nothing has been saved at this point.
      if (parsed.checkInNow) {
        const { data: task } = await service
          .schema("hotel")
          .from("housekeeping_tasks")
          .select("status")
          .eq("tenant_id", tenant.id)
          .eq("room_unit_id", unit.id)
          .neq("status", "ready")
          .limit(1)
          .maybeSingle();
        const readiness = mapRoomReadiness(unit.status as string, task?.status as string | undefined);
        if (readiness === "dirty" || readiness === "cleaning") {
          if (!parsed.confirmDirtyRoom) {
            return NextResponse.json(
              {
                error:
                  readiness === "cleaning"
                    ? `Room ${parsed.roomCode.trim()} is still being cleaned.`
                    : task?.status === "cleaned"
                      ? `Room ${parsed.roomCode.trim()} has been cleaned but not inspected yet.`
                      : `Room ${parsed.roomCode.trim()} hasn't been cleaned yet.`,
                code: "room_not_ready",
              },
              { status: 409 },
            );
          }
          roomNotReady = readiness;
        }
      }

      if (unit.room_type_code !== parsed.roomTypeCode) {
        const inv = roomTypes.find((t) => t.id === unit.room_type_code);
        const sel = roomTypes.find((t) => t.id === parsed.roomTypeCode);
        return NextResponse.json(
          {
            error: `Assigned room "${parsed.roomCode.trim()}" is "${inv?.name ?? unit.room_type_code}" (max ${
              inv?.maxOccupancy ?? "?"
            } guests). Selected room type is "${sel?.name ?? parsed.roomTypeCode}" (max ${
              sel?.maxOccupancy ?? "?"
            } guests). Choose a room that matches the selected type, change the room type to match this key, or leave assign room blank to assign later.`,
          },
          { status: 400 },
        );
      }

      roomUnitId = unit.id;
      roomTypeCode = unit.room_type_code;
    }

    const roomType = roomTypes.find((t) => t.id === roomTypeCode);
    if (!roomType) {
      return NextResponse.json(
        {
          error:
            "This room's type is not configured in hotel settings. Match room inventory types to pricing setup.",
        },
        { status: 400 },
      );
    }

    const occ = assertWithinRoomTypeOccupancy(
      roomType,
      parsed.adults,
      parsed.children ?? 0,
      parsed.infants ?? 0,
    );
    if (!occ.ok) {
      return NextResponse.json({ error: occ.message }, { status: 400 });
    }

    const arrivalAt = toUtcIso(parsed.arrivalDate, parsed.arrivalTime);
    const departureAt = toUtcIso(parsed.departureDate, parsed.departureTime);
    if (new Date(departureAt).getTime() <= new Date(arrivalAt).getTime()) {
      return NextResponse.json({ error: "Departure must be after arrival." }, { status: 400 });
    }

    const nights = calendarNightsBetween(parsed.arrivalDate, parsed.departureDate);

    // The price of each night comes from the rate book: the plan the booking was made on, or the
    // hotel's default plan for a walk-in. Where the hotel has set no prices this is the Settings rate.
    let bookedPlanCode: string | null = null;
    if (parsed.reservationId) {
      const { data: booked } = await service
        .schema("hotel")
        .from("reservations")
        .select("pricing_snapshot")
        .eq("tenant_id", tenant.id)
        .eq("id", parsed.reservationId)
        .maybeSingle();
      const code = (booked?.pricing_snapshot as { ratePlanCode?: unknown } | null)?.ratePlanCode;
      bookedPlanCode = typeof code === "string" && code ? code : null;
    }
    const rateBook = await rateBookFor(service, tenant.id, roomTypes, pricing, {
      since: parsed.arrivalDate < new Date().toISOString().slice(0, 10) ? parsed.arrivalDate : undefined,
    });
    const rates = stayRates(rateBook, {
      roomTypeCode,
      arrivalDay: parsed.arrivalDate,
      departureDay: parsed.departureDate,
      adults: parsed.adults,
      children: parsed.children ?? 0,
      planCode: bookedPlanCode,
    });
    const flatBar = nightlyBarBeforeDiscount(
      roomType,
      pricing,
      parsed.adults,
      parsed.children ?? 0,
      parsed.infants ?? 0,
    );
    const nightlyBars = rates && rates.bars.length === nights ? rates.bars : null;
    const expectedBar = nightlyBars
      ? Math.round((nightlyBars.reduce((s, b) => s + b, 0) / nightlyBars.length) * 100) / 100
      : flatBar;
    if (Math.abs(expectedBar - parsed.ratePerNightBar) > 0.05) {
      return NextResponse.json(
        { error: "Room rate is out of sync with server pricing. Refresh the page and try again." },
        { status: 400 },
      );
    }

    const pricingModel = computeWalkInRoomPricing({
      roomType,
      pricing,
      adults: parsed.adults,
      children: parsed.children ?? 0,
      infants: parsed.infants ?? 0,
      nights,
      discountPercent: parsed.discountPercent,
      discountScope: parsed.discountScope,
      taxExemptions: {
        exemptVat: parsed.taxExemptVat,
        exemptServiceCharge: parsed.taxExemptServiceCharge,
        exemptStateLevy: parsed.taxExemptStateLevy,
        exemptStampLevy: parsed.taxExemptStampLevy,
      },
      nightlyBars: nightlyBars ?? undefined,
    });

    const nowIso = new Date().toISOString();
    const primaryContact: GuestInsertContact = { phone: parsed.phone, email: parsed.email };

    let existingReservation: {
      id: string;
      confirmation_code: string;
      folio_number: string;
      registration_number: string;
    } | null = null;
    let existingPrimaryGuestId: string | null = null;

    if (parsed.reservationId) {
      const { data: existing } = await service
        .schema("hotel")
        .from("reservations")
        .select("id,confirmation_code,folio_number,registration_number,status")
        .eq("tenant_id", tenant.id)
        .eq("id", parsed.reservationId)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json({ error: "Reservation not found." }, { status: 404 });
      }
      if (existing.status !== "confirmed") {
        return NextResponse.json(
          { error: "This reservation is not awaiting check-in." },
          { status: 400 },
        );
      }

      const { data: primaryLink } = await service
        .schema("hotel")
        .from("reservation_guests")
        .select("guest_id")
        .eq("reservation_id", existing.id)
        .eq("is_primary", true)
        .maybeSingle();

      if (!primaryLink) {
        return NextResponse.json(
          { error: "Primary guest not found for this reservation." },
          { status: 500 },
        );
      }

      existingReservation = existing;
      existingPrimaryGuestId = primaryLink.guest_id as string;
    }

    // Payment before check-in (CP-5): decided before anything is saved, recorded once the stay exists.
    let paymentDecision: PaymentDecision | null = null;
    if (parsed.checkInNow) {
      const paymentRules = await loadCheckInPaymentRules(service, tenant.id);
      // A deposit typed on the form is recorded too, even when the hotel asks for nothing up front.
      if (paymentRules.dueKind !== "none" || (parsed.checkInPayment?.amount ?? 0) > 0) {
        const deposits = existingReservation
          ? await depositsPaidFor(service, tenant.id, existingReservation.id)
          : { booking: 0, atCheckIn: 0 };
        const before = checkinAmountDue(
          paymentRules,
          { stayTotal: pricingModel.taxes.grandTotal, nights, companyBilled: parsed.settlementMethod === "direct_bill" },
          deposits.booking,
          deposits.atCheckIn,
        );
        const decided = await decideCheckInPayment({
          service,
          tenantId: tenant.id,
          userId: user.id,
          signedInRole: auth.role,
          payment: parsed.checkInPayment,
          approvalPin: parsed.approvalPin,
          overrideReason: parsed.overrideReason,
          overridePayment: parsed.overridePayment,
          rules: paymentRules,
          before,
          confirm: {
            reservationId: existingReservation?.id ?? null,
            guestName: `${parsed.firstName} ${parsed.lastName}`.trim(),
            roomCode: parsed.roomCode?.trim() ?? null,
            paymentConfirmationId: parsed.paymentConfirmationId,
            confirmationFallback: parsed.confirmationFallback,
            fallbackPin: parsed.fallbackPin,
          },
        });
        if (!decided.ok) {
          return NextResponse.json({ error: decided.error, code: decided.code, ...refusalBody(decided) }, { status: decided.status });
        }
        paymentDecision = decided;
      }
    }

    let guestId: string;
    if (existingReservation && existingPrimaryGuestId) {
      const { error: guestUpdateError } = await service
        .schema("hotel")
        .from("guests")
        .update({
          title: guestTitleFromPayload(parsed.title),
          first_name: parsed.firstName,
          last_name: parsed.lastName,
          date_of_birth: parsed.dateOfBirth,
          // A detail the hotel does not ask for (left empty) keeps what the booking already holds.
          ...(parsed.nationality ? { nationality: parsed.nationality.toUpperCase() } : {}),
          ...(parsed.idNumber ? { id_type: parsed.idType, id_number: parsed.idNumber, id_expiry_date: resolveGuestIdExpiry(parsed.idType, parsed.idExpiryDate) } : {}),
          ...(parsed.phone ? { phone: parsed.phone } : {}),
          ...(parsed.email ? { email: parsed.email } : {}),
          ...(parsed.address?.trim() ? { address: parsed.address.trim() } : {}),
        })
        .eq("id", existingPrimaryGuestId);

      if (guestUpdateError) {
        console.error("[check-in] guest update:", guestUpdateError);
        return NextResponse.json({ error: "Could not update guest profile." }, { status: 500 });
      }
      guestId = existingPrimaryGuestId;
    } else {
      // A returning guest keeps their one profile: link to it instead of creating a duplicate.
      const match = await findExistingGuest(service, tenant.id, {
        idType: parsed.idType,
        idNumber: parsed.idNumber,
        firstName: parsed.firstName,
        lastName: parsed.lastName,
        email: parsed.email,
        phone: parsed.phone,
      }).catch(() => null);
      if (match) {
        guestId = match.id;
        await writeAuditLog({
          tenantId: tenant.id,
          actorUserId: user.id,
          action: "guest_matched_at_check_in",
          entityType: "guest",
          entityId: match.id,
          after: { matchedBy: match.reason },
        }).catch(() => undefined);
      } else {
        const { guest, error: guestError } = await insertGuestProfile(
          service,
          tenant.id,
          primaryGuestFields(parsed),
        );

        if (guestError || !guest) {
          console.error("[check-in] guest insert:", guestError);
          return NextResponse.json({ error: "Could not create guest profile." }, { status: 500 });
        }
        guestId = guest.id;
      }
    }

    // A VIP guest stays VIP on every later stay: the flag lives on the guest as well as on this booking.
    if (parsed.vipFlag) {
      const tagged = await setGuestTag(service, { tenantId: tenant.id, guestId, tag: "vip", enabled: true, actorUserId: user.id });
      if (!tagged.ok) console.warn("[check-in] vip tag not saved", tagged.error);
    } else if (existingReservation) {
      // Checking in an existing booking, the VIP box starts from the guest's own VIP status, so clearing it means
      // the desk is taking the status off. A walk-in can't do this: its form doesn't know the guest, so an empty
      // box there says nothing about whether they are VIP.
      const untagged = await setGuestTag(service, { tenantId: tenant.id, guestId, tag: "vip", enabled: false, actorUserId: user.id });
      if (!untagged.ok) console.warn("[check-in] vip tag not removed", untagged.error);
    }

    const confirmationCode = existingReservation?.confirmation_code ?? uniqueCode("XYV");
    const folioNumber = existingReservation?.folio_number ?? uniqueCode("XYV-F");
    const registrationNumber = existingReservation?.registration_number ?? uniqueCode("XYV-R");

    const remarksByPhase = {
      reservation: parsed.guestRemarksReservation?.trim() || "",
      check_in: parsed.guestRemarksCheckIn?.trim() || "",
      check_out: parsed.guestRemarksCheckOut?.trim() || "",
    };

    const blanketTaxExempt =
      parsed.taxExemptVat &&
      parsed.taxExemptServiceCharge &&
      parsed.taxExemptStateLevy &&
      parsed.taxExemptStampLevy;

    const pricingSnapshot = {
      currency: pricing.currency,
      modelVersion: 1,
      nights,
      nightlyBar: expectedBar,
      // Kept so later changes (extra nights, a longer stay) know which plan this stay is on and what a night after the last one costs.
      ratePlanCode: rates?.planCode ?? null,
      ratePlanName: rates?.planName ?? null,
      nightlySource: nightlyBars ? "rate_book" : "settings",
      extraNightBar: nightlyBars ? rates!.extraNightBar : expectedBar,
      discountPercent: parsed.discountPercent,
      discountScope: parsed.discountScope,
      nightlyAmounts: pricingModel.nightlyAmounts,
      roomSubtotalBeforeDiscount: pricingModel.roomSubtotalBeforeDiscount,
      roomDiscountAmount: pricingModel.roomDiscountAmount,
      roomSubtotalAfterDiscount: pricingModel.roomSubtotalAfterDiscount,
      taxes: pricingModel.taxes,
      taxExemptions: {
        vat: parsed.taxExemptVat,
        serviceCharge: parsed.taxExemptServiceCharge,
        stateLevy: parsed.taxExemptStateLevy,
        stampLevy: parsed.taxExemptStampLevy,
      },
      settlement: {
        method: parsed.settlementMethod,
        settlementType: parsed.settlementType ?? null,
        cardLast4:
          parsed.settlementMethod === "pos" ? null : (parsed.cardLast4 ?? null),
        cardExpiry:
          parsed.settlementMethod === "pos" ? null : (parsed.cardExpiry ?? null),
        billToAccount: parsed.billToAccount ?? null,
        poNumber: parsed.poNumber ?? null,
        preauthAmount: parsed.preauthAmount ?? null,
      },
      computedAt: nowIso,
    };

    // The room the guest asked for is a wish, not a hold: it never blocks the booking, but the desk is told
    // when it will not be free so they can talk to the guest.
    const warnings: string[] = [];
    let requestedRoomUnitId: string | null = null;
    const requestedCode = parsed.requestedRoomCode?.trim();
    if (requestedCode) {
      const { data: reqUnit } = await service
        .schema("hotel")
        .from("room_units")
        .select("id,room_code,status")
        .eq("tenant_id", tenant.id)
        .eq("room_code", requestedCode)
        .maybeSingle();
      if (!reqUnit) {
        warnings.push(`Requested room ${requestedCode} was not found, so it was not saved.`);
      } else {
        requestedRoomUnitId = reqUnit.id as string;
        if (reqUnit.status === "out_of_order" || reqUnit.status === "maintenance") {
          warnings.push(`Requested room ${requestedCode} is out of service right now.`);
        } else {
          const { data: busy } = await service
            .schema("hotel")
            .from("reservations")
            .select("id,confirmation_code,status,departure_at")
            .eq("tenant_id", tenant.id)
            .eq("room_unit_id", reqUnit.id)
            .in("status", ["confirmed", "checked_in"])
            .lt("arrival_at", departureAt)
            .or(`departure_at.gt."${arrivalAt}",status.eq.checked_in`)
            .neq("id", parsed.reservationId ?? "00000000-0000-0000-0000-000000000000")
            .limit(20);
          // A guest in the house past their departure day still holds the room tonight.
          const holder = (busy ?? []).find((b) => {
            const leaves = dayOf(b.departure_at as string);
            const until = roomHeldUntil(b.status as string, leaves, countingToday());
            return until !== leaves ? until > dayOf(arrivalAt) : Date.parse(b.departure_at as string) > Date.parse(arrivalAt);
          });
          if (holder) {
            warnings.push(`Requested room ${requestedCode} is already taken for some of these nights (booking ${holder.confirmation_code}).`);
          }
        }
      }
    }

    const reservationFields = {
      status: parsed.checkInNow ? ("checked_in" as const) : ("confirmed" as const),
      arrival_at: arrivalAt,
      departure_at: departureAt,
      nights,
      adults: parsed.adults,
      children_json: buildChildrenJson(parsed.children ?? 0, parsed.infants ?? 0),
      purpose_of_visit: parsed.purposeOfVisit,
      room_type_code: roomTypeCode,
      room_unit_id: roomUnitId,
      requested_room_unit_id: requestedRoomUnitId,
      discount_package_code: discountPackageCode,
      // Who agreed to a discount above the limit. Cleared if the discount is gone; kept as is when unchanged.
      ...(newDiscountApproval
        ? { discount_approved_by: newDiscountApproval.approverId, discount_approved_at: nowIso }
        : parsed.discountPercent <= 0 || parsed.discountScope === "none"
          ? { discount_approved_by: null, discount_approved_at: null }
          : {}),
      rate_type: parsed.rateType,
      season_code: parsed.seasonCode?.trim() || null,
      rate_per_night: expectedBar,
      ...(rates?.planId ? { rate_plan_id: rates.planId, rate_plan_code: rates.planCode } : {}),
      total_room_charges: pricingModel.roomSubtotalAfterDiscount,
      rate_overridden: parsed.rateOverridden,
      rate_override_reason: parsed.rateOverrideReason?.trim() || null,
      show_rate_on_registration_card: parsed.showRateOnRegistrationCard,
      vat_applicable: !parsed.taxExemptVat,
      tax_exempt: blanketTaxExempt,
      tax_exemption_reason: parsed.taxExemptionReason?.trim() || null,
      tax_exemption_doc_ref: parsed.taxExemptionDocRef?.trim() || null,
      settlement_method: parsed.settlementMethod,
      preauth_amount: parsed.preauthAmount ?? null,
      bill_to_account: parsed.billToAccount?.trim() || null,
      po_number: parsed.poNumber?.trim() || null,
      bill_to_contact_name: parsed.billToContactName?.trim() || null,
      bill_to_contact_phone: parsed.billToContactPhone?.trim() || null,
      bill_to_contact_email: parsed.billToContactEmail?.trim() || null,
      min_payment_per_day: parsed.minPaymentPerDayToExtend ?? null,
      booking_channel: parsed.bookingChannel?.trim() || null,
      market_segment: parsed.marketSegment,
      source: parsed.source,
      travel_agent_name: parsed.travelAgentName?.trim() || null,
      commission_plan: parsed.commissionPlan?.trim() || null,
      commission_value: parsed.commissionValue ?? null,
      guest_remarks: parsed.guestRemarksCheckIn?.trim() || null,
      voucher_number: parsed.voucherNumber?.trim() || null,
      vip_flag: parsed.vipFlag ?? false,
      checked_in_at: parsed.checkInNow ? nowIso : null,
      checked_in_by_staff_id: parsed.checkInNow ? (parsed.checkedInByUserId ?? null) : null,
      generate_bill: parsed.generateBill,
      immigration_registration_required: parsed.immigrationRegistrationRequired,
      pricing_snapshot: pricingSnapshot,
      remarks_by_phase: remarksByPhase,
      guarantee_release_date: parsed.guaranteeReleaseDate ?? null,
    };

    let reservation: { id: string; confirmation_code: string };

    if (existingReservation) {
      const { data: updated, error: resUpdateError } = await service
        .schema("hotel")
        .from("reservations")
        .update(reservationFields)
        .eq("id", existingReservation.id)
        .eq("tenant_id", tenant.id)
        .select("id,confirmation_code")
        .single();

      if (resUpdateError || !updated) {
        console.error("[check-in] reservation update:", resUpdateError);
        return NextResponse.json({ error: "Could not update reservation." }, { status: 500 });
      }
      reservation = updated;

      // Additional guests are re-captured on every submission — clear the old set before
      // re-inserting so edits (added/removed companions) don't orphan stale links.
      const { data: oldLinks } = await service
        .schema("hotel")
        .from("reservation_guests")
        .select("guest_id")
        .eq("reservation_id", existingReservation.id)
        .eq("is_primary", false);
      const oldGuestIds = (oldLinks ?? []).map((l) => l.guest_id as string);
      if (oldGuestIds.length > 0) {
        await service
          .schema("hotel")
          .from("reservation_guests")
          .delete()
          .eq("reservation_id", existingReservation.id)
          .eq("is_primary", false);
        await service.schema("hotel").from("guests").delete().in("id", oldGuestIds);
      }
    } else {
      const { data: inserted, error: resError } = await service
        .schema("hotel")
        .from("reservations")
        .insert({
          tenant_id: tenant.id,
          confirmation_code: confirmationCode,
          folio_number: folioNumber,
          registration_number: registrationNumber,
          ...reservationFields,
        })
        .select("id,confirmation_code")
        .single();

      if (resError || !inserted) {
        console.error("[check-in] reservation insert:", resError);
        return NextResponse.json({ error: "Could not create reservation." }, { status: 500 });
      }
      reservation = inserted;

      const { error: linkError } = await service.schema("hotel").from("reservation_guests").insert({
        reservation_id: reservation.id,
        guest_id: guestId,
        is_primary: true,
        relationship: "primary",
      });

      if (linkError) {
        console.error("[check-in] reservation_guests:", linkError);
        return NextResponse.json({ error: "Could not link guest to stay." }, { status: 500 });
      }
    }

    const extraLinks: { reservation_id: string; guest_id: string; is_primary: boolean; relationship: string }[] = [];

    for (const adult of parsed.additionalAdults ?? []) {
      const { guest: extraGuest, error: extraErr } = await insertGuestProfile(
        service,
        tenant.id,
        accompanyingAdultFields(adult, primaryContact),
      );
      if (extraErr || !extraGuest) {
        console.error("[check-in] additional adult guest:", extraErr);
        return NextResponse.json({ error: "Could not create accompanying guest profile." }, { status: 500 });
      }
      extraLinks.push({
        reservation_id: reservation.id,
        guest_id: extraGuest.id,
        is_primary: false,
        relationship: "adult",
      });
    }

    for (const child of parsed.childGuests ?? []) {
      const { guest: childGuest, error: childErr } = await insertGuestProfile(
        service,
        tenant.id,
        minorGuestFields(child, primaryContact, "child"),
      );
      if (childErr || !childGuest) {
        console.error("[check-in] child guest:", childErr);
        return NextResponse.json({ error: "Could not create child guest profile." }, { status: 500 });
      }
      extraLinks.push({
        reservation_id: reservation.id,
        guest_id: childGuest.id,
        is_primary: false,
        relationship: "child",
      });
    }

    for (const infant of parsed.infantGuests ?? []) {
      const { guest: infantGuest, error: infantErr } = await insertGuestProfile(
        service,
        tenant.id,
        minorGuestFields(infant, primaryContact, "infant"),
      );
      if (infantErr || !infantGuest) {
        console.error("[check-in] infant guest:", infantErr);
        return NextResponse.json({ error: "Could not create infant guest profile." }, { status: 500 });
      }
      extraLinks.push({
        reservation_id: reservation.id,
        guest_id: infantGuest.id,
        is_primary: false,
        relationship: "infant",
      });
    }

    // A main guest under 18 is checked in with their parent or guardian's details kept on the stay.
    // The schema has already refused a minor without one; a guardian sent for an adult is not saved.
    const guardian = isMinorOn(parsed.dateOfBirth, parsed.arrivalDate) ? parsed.guardian : null;
    if (guardian) {
      const { guest: guardianGuest, error: guardianErr } = await insertGuestProfile(
        service,
        tenant.id,
        accompanyingAdultFields(guardian, primaryContact),
      );
      if (guardianErr || !guardianGuest) {
        console.error("[check-in] guardian guest:", guardianErr);
        return NextResponse.json({ error: "Could not save the parent or guardian's details." }, { status: 500 });
      }
      extraLinks.push({
        reservation_id: reservation.id,
        guest_id: guardianGuest.id,
        is_primary: false,
        relationship: guardian.relationship,
      });
    }

    if (extraLinks.length > 0) {
      const { error: bulkLinkErr } = await service.schema("hotel").from("reservation_guests").insert(extraLinks);
      if (bulkLinkErr) {
        console.error("[check-in] reservation_guests bulk:", bulkLinkErr);
        return NextResponse.json({ error: "Could not link all guests to stay." }, { status: 500 });
      }
    }

    if (parsed.checkInNow && roomUnitId) {
      await service
        .schema("hotel")
        .from("room_units")
        .update({ status: "occupied" })
        .eq("id", roomUnitId)
        .eq("tenant_id", tenant.id);

      await writeAuditLog({
        tenantId: tenant.id,
        actorUserId: user.id,
        action: "check_in",
        entityType: "room_unit",
        entityId: roomUnitId,
        after: { room_code: parsed.roomCode, status: "occupied", ...(roomNotReady ? { room_not_ready: roomNotReady, confirmed_by_desk: true } : {}) },
      });
    }

    await writeAuditLog({
      tenantId: tenant.id,
      actorUserId: user.id,
      action: parsed.checkInNow ? "check_in" : "reservation_created",
      entityType: "reservation",
      entityId: reservation.id,
      after: {
        confirmation_code: reservation.confirmation_code,
        ...(guardian ? { minor: true, guardian: `${guardian.firstName} ${guardian.lastName}`, guardianRelationship: guardian.relationship } : {}),
      },
    });

    if (newDiscountApproval) {
      await writeAuditLog({
        tenantId: tenant.id,
        actorUserId: user.id,
        action: "checkin_discount_approved",
        entityType: "reservation",
        entityId: reservation.id,
        after: { via: newDiscountApproval.via, percent: newDiscountApproval.percent, scope: newDiscountApproval.scope, approvedBy: newDiscountApproval.approverId, enteredBy: user.id, code: discountPackageCode },
      }).catch(() => undefined);
      await tellManager(auth, { type: "big_discount_given", what: "Room discount", amount: pricingModel.roomDiscountAmount, currency: pricing.currency, reason: `${newDiscountApproval.percent}% off ${reservation.confirmation_code}`, entityType: "reservation", entityId: reservation.id }).catch(() => undefined);
    }

    if (parsed.checkInNow) {
      await postWalkInFolioBundle(service, {
        tenantId: tenant.id,
        reservationId: reservation.id,
        nights,
        postedBy: user.id,
        currencyCode: pricing.currency,
        pricing: pricingModel,
        discountPercent: parsed.discountPercent,
        discountScope: parsed.discountScope,
      });
      // Money taken at the desk before check-in is recorded as a held deposit, then moved onto the bill below.
      let paidAtDesk = 0;
      if (paymentDecision) {
        const recorded = await recordCheckInPayment(service, {
          tenantId: tenant.id,
          userId: user.id,
          reservation,
          decision: paymentDecision,
          guestName: `${parsed.firstName} ${parsed.lastName}`.trim(),
          roomCode: parsed.roomCode?.trim() ?? null,
        });
        if (recorded.ok) paidAtDesk = recorded.paidNow;
        else {
          console.error("[check-in] desk payment not recorded", recorded.error);
          warnings.push(`The payment taken at the desk could not be recorded (${recorded.error}). Record it on the bill.`);
        }
      }
      // A booking checked in from this form brings its deposits onto the bill.
      if (existingReservation || paidAtDesk > 0) {
        await applyDepositsToFolio(service, { tenantId: tenant.id, reservationId: reservation.id, userId: user.id, currency: pricing.currency });
      }
    } else if (!existingReservation) {
      // A new booking keeps the deposit it was asked for, whatever the policy says later.
      await snapshotDeposit(service, tenant.id, reservation.id);
    }

    // The travel agent who earns commission on this stay, at their current rate.
    if (parsed.travelAgentId) {
      const agent = await setStayAgent(service, { tenantId: tenant.id, reservationId: reservation.id, agentId: parsed.travelAgentId });
      if (!agent.ok) console.warn("[check-in] travel agent not set", agent.error);
    }

    // In-room ordering: the stay's PIN and "My stay" link, shown once here and never stored in plain text.
    const roomOrder = parsed.checkInNow && roomUnitId
      ? await issueStayPinSafely(service, { tenantId: tenant.id, reservationId: reservation.id }, "check-in")
      : null;

    const guestName = `${parsed.firstName} ${parsed.lastName}`;
    if (parsed.checkInNow) {
      await notifyWalkInCheckIn({
        tenantId: tenant.id,
        guestName,
        confirmationCode,
        entityId: reservation.id,
      });
    } else {
      await notifyReservationCreated({
        tenantId: tenant.id,
        guestName,
        confirmationCode,
        arrivalDate: parsed.arrivalDate,
        entityId: reservation.id,
      });
    }

    if (parsed.vipFlag) {
      await notifyVipArrival({
        tenantId: tenant.id,
        guestName,
        roomCode: parsed.roomCode?.trim() ?? null,
        entityId: reservation.id,
      });
    }

    return NextResponse.json({
      ok: true,
      confirmationCode: reservation.confirmation_code,
      reservationId: reservation.id,
      folioNumber,
      registrationNumber,
      grandTotal: pricingModel.taxes.grandTotal,
      warnings,
      roomOrderPin: roomOrder?.pin,
      roomOrderLinkToken: roomOrder?.linkToken,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    console.error("[check-in]", error);
    return NextResponse.json({ error: "Check-in failed." }, { status: 500 });
  }
}
