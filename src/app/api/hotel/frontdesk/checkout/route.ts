import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { revokeAllKeys } from "@/lib/hms/reservation-keys";
import { rotateRoomKeySafely } from "@/lib/hms/room-orders/access";
import { syncLoyaltyEarnings } from "@/lib/hms/guest-loyalty";
import { requestStayFeedback } from "@/lib/hms/stay-feedback";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { EARLY_CHECKOUT_ADJUSTMENT_REF, getFolioForReservation, getTenantFolioSettings, adjustFolioForEarlyCheckout, verifyManagerPin } from "@/lib/hms/folio";
import { tellManager } from "@/lib/hms/manager/notices";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import {
  postExtraNightCharges,
  summariseExtraNights,
  type ExtraNightReservation,
} from "@/lib/hms/folio-extra-nights";
import { notifyCheckoutCompleted, notifyCommissionDue, notifyOverdueCheckout } from "@/lib/hms/notification-rules";
import { openOrEscalateHousekeepingTask } from "@/lib/hms/housekeeping-tasks";
import { setRoomStatus } from "@/lib/hms/room-status";
import { executeKeyRevoke } from "@/lib/hms/integrations/smart-lock";
import { assignInvoiceNumber, sendInvoiceEmail } from "@/lib/hms/folio-invoice";
import { billWindowsToAccounts, loadWindows, planWindowBilling, summariseWindows } from "@/lib/hms/folio-windows";
import { postCommissionBill } from "@/lib/hms/folio-commission";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { guestContact, resyncChannelsAfterOffline } from "@/lib/hms/offline-stays";
import { formatMoney } from "@/lib/hms/reports/model";
import { getHotelTimeZone, hotelWallClockIso } from "@/lib/hms/business-date";
import { loadPaymentConfirmationRules, settleRejections, unsettledRejections } from "@/lib/hms/payment-confirmation";

const CheckoutSchema = offlineMetaSchema
  .extend({
    slug: z.string().min(1),
    reservationId: z.string().uuid().optional(),
    roomCode: z.string().min(1).max(20).optional(),
    notes: z.string().max(500).optional(),
    overrideBalance: z.boolean().optional(),
    /** Needed with overrideBalance from anyone but an owner or admin. */
    managerPin: z.string().max(20).optional(),
    /** Offline: the balance the device showed when the guest left (from its saved copy). */
    localBalance: z.number().optional(),
  })
  .refine((d) => d.reservationId || d.roomCode, {
    message: "reservationId or roomCode required",
  });

/** A check-out made with no connection is accepted for three days (the folio limit). */
const CHECK_OUT_MAX_AGE_HOURS = 72;

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" }) : "an unknown time";

/**
 * Checks a guest out. Sent online, or (offline plan OF-7) from a device that had no connection. One that waited
 * on a device always stands (the guest has gone): the bill was settled from the saved copy, so anything posted
 * elsewhere since goes to "Balance after check-out" in Needs attention, with the guest's contact.
 */
export async function POST(req: Request) {
  try {
    const body = CheckoutSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const refusal: { balance?: number; canConfirm?: boolean } = {};
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-check-out",
      endpoint: "/api/hotel/frontdesk/checkout",
      meta: body,
      maxAgeHours: CHECK_OUT_MAX_AGE_HOURS,
      handler: (ctx) => checkOut(req, body, auth, ctx, refusal),
    });
    // The checkout dialog shows the amount due beside the refusal.
    if ((out.body.code === "balance_due" || out.body.code === "payment_rejected" || out.body.code === "manager_pin") && refusal.balance != null) out.body.balance = refusal.balance;
    // An owner or admin may let the guest leave owing, once they have seen the amount and said yes.
    if (out.body.code === "balance_due" && refusal.canConfirm) out.body.canConfirm = true;
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[checkout]", e);
    return NextResponse.json({ error: "Checkout failed." }, { status: 500 });
  }
}

type Auth = Exclude<Awaited<ReturnType<typeof requireHotelApiSection>>, { error: string }>;

async function checkOut(
  req: Request,
  body: z.infer<typeof CheckoutSchema>,
  auth: Auth,
  ctx: { tookOffline: boolean; offlineAt: Date | null },
  refusal: { balance?: number; canConfirm?: boolean },
): Promise<OfflineOutcome> {
  {
    let query = auth.service
      .schema("hotel")
      .from("reservations")
      .select(
        "id,confirmation_code,arrival_at,departure_at,nights,checked_in_at,rate_per_night,total_room_charges,room_unit_id,status,tenant_id,commission_plan,commission_value,folio_number,vat_applicable,tax_exempt,pricing_snapshot,extra_nights_confirmed_on",
      )
      .eq("tenant_id", auth.tenant.id)
      .eq("status", "checked_in");

    if (body.reservationId) {
      query = query.eq("id", body.reservationId);
    } else if (body.roomCode) {
      const { data: unit } = await auth.service
        .schema("hotel")
        .from("room_units")
        .select("id")
        .eq("tenant_id", auth.tenant.id)
        .eq("room_code", body.roomCode.trim())
        .maybeSingle();
      if (!unit) return { refused: "Room not found.", status: 404 };
      query = query.eq("room_unit_id", unit.id);
    }

    const { data: reservation, error: findError } = await query.maybeSingle();
    if (findError || !reservation) {
      // Checked out from another desk while this waited on the device: both versions, into Needs attention.
      if (ctx.tookOffline && body.reservationId) {
        const { data: other } = await auth.service
          .schema("hotel")
          .from("reservations")
          .select("status,checked_out_at,confirmation_code")
          .eq("tenant_id", auth.tenant.id)
          .eq("id", body.reservationId)
          .maybeSingle();
        if (other && other.status !== "checked_in") {
          const g = await guestContact(auth.service, body.reservationId);
          const theirs =
            other.status === "checked_out"
              ? `Server: already checked out at ${when(other.checked_out_at as string | null)} from another desk.`
              : `Server: the booking is ${String(other.status).replace("_", " ")}.`;
          return {
            refused: `Check-out not saved again for ${g.name} (${other.confirmation_code}). This device: checked out at ${when(ctx.offlineAt?.toISOString())}. ${theirs}`,
            code: "conflict",
            status: 409,
          };
        }
      }
      return { refused: "No active stay found to check out.", status: 404 };
    }

    // Made offline: the guest left when the device says, not when it synced.
    const nowIso = (ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt : new Date()).toISOString();
    const checkoutAt = new Date(nowIso);
    const pricing = normalizePricingSetup(auth.tenant.pricing_setup);
    const currency = pricing.currency;

    const extraNights = await postExtraNightCharges(auth.service, {
      tenantId: auth.tenant.id,
      reservation: reservation as ExtraNightReservation,
      pricing,
      postedBy: auth.user.id,
      now: checkoutAt,
    });
    if (extraNights.postedNights.length > 0) {
      await writeAuditLog({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "folio_extra_nights_charged",
        entityType: "reservation",
        entityId: reservation.id,
        after: { nights: extraNights.postedNights, amount: extraNights.postedAmount },
      });
    }

    let earlyCheckoutCredit = 0;
    let actualStayNights: number | null = null;
    if (reservation.checked_in_at) {
      const adjustment = await adjustFolioForEarlyCheckout(auth.service, {
        tenantId: auth.tenant.id,
        reservationId: reservation.id,
        bookedNights: reservation.nights,
        checkedInAt: reservation.checked_in_at,
        checkoutAt,
        postedBy: auth.user.id,
        currencyCode: currency,
      });
      actualStayNights = adjustment.actualNights;
      if (adjustment.adjusted) {
        earlyCheckoutCredit = adjustment.creditAmount;
        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "folio_early_checkout_adjustment",
          entityType: "reservation",
          entityId: reservation.id,
          after: {
            bookedNights: reservation.nights,
            actualNights: adjustment.actualNights,
            unusedNights: adjustment.unusedNights,
            creditAmount: adjustment.creditAmount,
          },
        });
      }
    }

    const folio = await getFolioForReservation(auth.service, auth.tenant.id, reservation.id);
    // An earlier try may have credited the unused nights and then been held up (money still owed). The stay's own
    // nights and room charge were not cut then, so they are cut now, by the nights that credit was for.
    if (earlyCheckoutCredit === 0) {
      const earlier = folio.lines.filter((l) => !l.voided_at && l.reference === EARLY_CHECKOUT_ADJUSTMENT_REF && Number(l.metadata?.bookedNights) === reservation.nights);
      const stayed = Number(earlier[0]?.metadata?.actualNights);
      if (stayed > 0 && stayed < reservation.nights) {
        actualStayNights = stayed;
        earlyCheckoutCredit = Math.round(earlier.reduce((s, l) => s + Math.abs(Number(l.amount)), 0) * 100) / 100;
      }
    }
    const settings = await getTenantFolioSettings(auth.service, auth.tenant.id);

    // Windows linked to a company account are billed to it; the guest settles the rest.
    const { payers } = await loadWindows(auth.service, auth.tenant.id, reservation.id);
    const windows = summariseWindows(folio.lines, payers, "Guest");
    const { dueNow } = planWindowBilling(windows);
    // A payment accounting rejected (CP-10): the bill already owes it again. Once the bill is clear it is settled;
    // until then the hotel's setting may hold checkout, whatever the balance rule says. Owners and admins may go on.
    const rejected = await unsettledRejections(auth.service, auth.tenant.id, reservation.id);
    if (rejected.length) {
      if (dueNow <= 0.01) {
        await settleRejections(auth.service, { tenantId: auth.tenant.id, userId: auth.user.id, reservationId: reservation.id });
      } else if (!ctx.tookOffline && !isAdminLikeRole(auth.role)) {
        const confirmRules = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
        if (confirmRules.rejectBlocksCheckout) {
          refusal.balance = dueNow;
          const total = rejected.reduce((s, r) => s + r.amount, 0);
          return {
            refused: `Accounting rejected ${formatMoney(total, currency)} paid on this stay. Take the payment again before checkout, or ask an owner or admin.`,
            code: "payment_rejected",
            status: 409,
          };
        }
      }
    }
    // A check-out that waited on a device stands: the guest has gone. What is still owed is flagged below.
    const leavesOwing = dueNow > 0.01 && !ctx.tookOffline && !settings.allowCheckoutWithBalance;
    if (leavesOwing) {
      refusal.balance = dueNow;
      if (!body.overrideBalance) {
        refusal.canConfirm = isAdminLikeRole(auth.role);
        return { refused: "Outstanding folio balance must be settled before checkout.", code: "balance_due", status: 409 };
      }
      // Ticking the box is not enough: a manager has to agree, by doing it themself or with their PIN.
      if (!(await verifyManagerPin(auth.service, auth.tenant.id, body.managerPin, auth.role))) {
        return {
          refused: body.managerPin?.trim() ? "That manager PIN isn't right." : "Letting a guest leave with money owed needs a manager's PIN.",
          code: "manager_pin",
          status: 403,
        };
      }
    }

    let unitCode: string | null = null;
    if (reservation.room_unit_id) {
      const { data: unit } = await auth.service.schema("hotel").from("room_units").select("room_code").eq("id", reservation.room_unit_id).maybeSingle();
      unitCode = (unit?.room_code as string | undefined) ?? null;
    }
    const billing = await billWindowsToAccounts(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: reservation.id,
      confirmationCode: reservation.confirmation_code,
      folioNumber: reservation.folio_number,
      roomCode: unitCode,
      windows,
      currency,
      userId: auth.user.id,
    });
    if (!billing.ok) return { refused: billing.error, status: 409 };
    for (const b of billing.billed) {
      await writeAuditLog({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "folio_window_billed_to_account",
        entityType: "reservation",
        entityId: reservation.id,
        after: b,
      });
    }

    // Departure is kept as the hotel's clock time, like the arrival, so "now" is turned to that clock too.
    const departedAt = hotelWallClockIso(checkoutAt, await getHotelTimeZone(auth.service, auth.tenant.id));
    const wasOverdue = new Date(reservation.departure_at).getTime() < new Date(departedAt).getTime();

    const bookedTotal = Number(reservation.total_room_charges) || 0;
    const bookedNights = Math.max(1, reservation.nights);
    const adjustedRoomTotal =
      earlyCheckoutCredit > 0 && actualStayNights != null
        ? Math.round(bookedTotal * (actualStayNights / bookedNights) * 100) / 100
        : bookedTotal;
    const extra = summariseExtraNights(folio.lines);

    const { error: resError } = await auth.service
      .schema("hotel")
      .from("reservations")
      .update({
        status: "checked_out",
        checked_out_at: nowIso,
        departure_at: departedAt,
        ...(earlyCheckoutCredit > 0 && actualStayNights != null
          ? {
              nights: actualStayNights,
              total_room_charges: adjustedRoomTotal,
            }
          : extra.nights > 0
            ? {
                nights: bookedNights + extra.nights,
                total_room_charges: Math.round((bookedTotal + extra.roomTotal) * 100) / 100,
              }
            : {}),
      })
      .eq("id", reservation.id);

    if (resError) throw new Error(`Could not complete checkout: ${resError.message}`);

    await revokeAllKeys(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: reservation.id,
      userId: auth.user.id,
      reason: "Guest checked out",
    });

    // The room's ordering QR gets a new secret and the guest's ordering sessions end.
    if (reservation.room_unit_id) {
      await rotateRoomKeySafely(auth.service, { tenantId: auth.tenant.id, roomUnitId: reservation.room_unit_id }, "checkout");
    }

    let roomCode = body.roomCode?.trim() ?? "—";
    if (reservation.room_unit_id) {
      const { data: unit } = await auth.service
        .schema("hotel")
        .from("room_units")
        .select("room_code")
        .eq("id", reservation.room_unit_id)
        .maybeSingle();
      if (unit) roomCode = unit.room_code;

      await setRoomStatus(auth.service, {
        tenantId: auth.tenant.id,
        roomUnitId: reservation.room_unit_id,
        status: "dirty",
        actorUserId: auth.user.id,
        roomCode,
        extra: { notes: body.notes ?? null },
      });

      await openOrEscalateHousekeepingTask(auth.service, {
        tenantId: auth.tenant.id,
        roomUnitId: reservation.room_unit_id,
        taskType: "checkout_clean",
        reservationId: reservation.id,
        guestLeft: true,
      });

      try {
        await executeKeyRevoke({
          supabase: auth.service,
          tenantId: auth.tenant.id,
          tenant: { smart_lock_setup: auth.tenant.smart_lock_setup },
          roomUnitId: reservation.room_unit_id,
          roomCode,
          reservationId: reservation.id,
          staffUserId: auth.user.id,
        });
      } catch (e) {
        console.warn("[checkout] key revoke failed", e);
      }
    }

    const { data: rg } = await auth.service
      .schema("hotel")
      .from("reservation_guests")
      .select("guests(first_name,last_name,email)")
      .eq("reservation_id", reservation.id)
      .eq("is_primary", true)
      .maybeSingle();

    type GuestEmbed =
      | { first_name: string; last_name: string; email: string | null }
      | { first_name: string; last_name: string; email: string | null }[];
    const raw = rg?.guests as GuestEmbed | null;
    const guest = Array.isArray(raw) ? raw[0] : raw;
    const guestName = guest ? `${guest.first_name} ${guest.last_name}`.trim() : "Guest";

    // Anything the guest overpaid (say, after the early check-out credit) is shown so it can be refunded.
    const finalLines = await getFolioForReservation(auth.service, auth.tenant.id, reservation.id);
    const owedBack = Math.round(Math.max(0, -finalLines.windowBalances.guest) * 100) / 100;

    // The final invoice: numbered now, and emailed to the guest as a PDF (it is also the receipt).
    const invoiceNumber = await assignInvoiceNumber(auth.service, auth.tenant.id, reservation.id);
    let receiptSent = false;
    if (guest?.email) {
      const sent = await sendInvoiceEmail(auth.service, { tenantId: auth.tenant.id, reservationId: reservation.id });
      receiptSent = sent.ok;
      if (!sent.ok) console.warn("[checkout] invoice email failed", sent.error);
    }

    // The feedback link, by email. Never holds up a checkout: a failure is only logged.
    let feedbackSent = false;
    if (guest?.email) {
      try {
        const asked = await requestStayFeedback(auth.service, {
          tenantId: auth.tenant.id,
          reservationId: reservation.id,
          channel: "email",
          origin: new URL(req.url).origin,
        });
        feedbackSent = asked.ok;
        if (!asked.ok) console.warn("[checkout] feedback link not sent", asked.error);
      } catch (e) {
        console.warn("[checkout] feedback link failed", e);
      }
    }

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "checkout_completed",
      entityType: "reservation",
      entityId: reservation.id,
      after: { room_code: roomCode, status: "checked_out", ...(leavesOwing ? { left_owing: dueNow } : {}) },
    });
    if (leavesOwing) {
      await tellManager(auth, { type: "guest_left_owing", what: "Guest left with money owed", amount: dueNow, currency, reason: `${guestName}, room ${roomCode}`, entityType: "reservation", entityId: reservation.id });
    }

    await notifyCheckoutCompleted({
      tenantId: auth.tenant.id,
      guestName,
      roomCode,
      wasOverdue,
      entityId: reservation.id,
    });

    if (wasOverdue) {
      await notifyOverdueCheckout({
        tenantId: auth.tenant.id,
        guestName,
        roomCode,
        entityId: reservation.id,
      });
    }

    // Loyalty: the stay earns its points as the guest leaves. Never holds up a checkout.
    try {
      await syncLoyaltyEarnings(auth.service, auth.tenant.id, undefined, reservation.id);
    } catch (e) {
      console.warn("[checkout] loyalty points failed", e);
    }

    // The travel agent's commission on the room, posted as a supplier bill the hotel owes them.
    const commissionResult = await postCommissionBill(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: reservation.id,
      lines: finalLines.lines,
      currency,
      userId: auth.user.id,
    });
    if (commissionResult.posted) {
      await writeAuditLog({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "agent_commission_billed",
        entityType: "reservation",
        entityId: reservation.id,
        after: { billId: commissionResult.billId, amount: commissionResult.amount, agent: commissionResult.agentName, status: commissionResult.status },
      });
      await notifyCommissionDue({
        tenantId: auth.tenant.id,
        guestName,
        amount: commissionResult.amount,
        entityId: reservation.id,
      });
    } else if (commissionResult.reason) {
      console.warn("[checkout] commission not billed", commissionResult.reason);
    }

    if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline check-out synced");

    const result = {
      confirmationCode: reservation.confirmation_code,
      roomCode,
      earlyCheckoutCredit: earlyCheckoutCredit > 0 ? earlyCheckoutCredit : undefined,
      actualNights: actualStayNights ?? undefined,
      extraNights: extra.nights > 0 ? extra.nights : undefined,
      extraNightsTotal: extra.nights > 0 ? extra.total : undefined,
      // Nights past the automatic limit that staff chose not to confirm, so weren't charged.
      unchargedNights: extraNights.waitingNights.length > 0 ? extraNights.waitingNights.length : undefined,
      receiptSent,
      feedbackSent,
      commission: commissionResult.posted ? { agent: commissionResult.agentName, amount: commissionResult.amount, status: commissionResult.status } : undefined,
      owedBack: owedBack > 0.009 ? owedBack : undefined,
      billedToAccounts: billing.billed.length ? billing.billed : undefined,
      invoiceNumber: invoiceNumber ?? undefined,
      receiptEmail: receiptSent ? guest?.email : undefined,
    };

    // Balance after check-out (plan section 6): charges posted elsewhere after the bill was settled on the device.
    const owedNow = Math.round(Math.max(0, finalLines.windowBalances.guest) * 100) / 100;
    if (ctx.tookOffline && owedNow > 0.009) {
      const g = await guestContact(auth.service, reservation.id);
      const reach = [g.phone, g.email].filter(Boolean).join(", ") || "no phone or email on file";
      const shown = body.localBalance != null ? ` The device showed ${formatMoney(body.localBalance, currency)} owed when the guest left.` : "";
      return {
        needsAttention: `Balance after check-out: ${formatMoney(owedNow, currency)} still owed by ${g.name} (room ${roomCode}, ${reservation.confirmation_code}).${shown} Contact: ${reach}.`,
        entityType: "reservation",
        entityId: reservation.id,
        result: { ...result, balanceAfterCheckout: owedNow },
      };
    }
    return { ok: true, entityType: "reservation", entityId: reservation.id, result };
  }
}