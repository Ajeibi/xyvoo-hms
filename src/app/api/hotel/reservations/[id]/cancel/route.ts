import { NextResponse } from "next/server";
import { z } from "zod";
import { managerApproved, requireReservationsApi, todayDay } from "@/lib/hms/reservations-api";
import { cancelReservation, previewCancellation } from "@/lib/hms/reservation-cancellation";
import { sendReservationEmail } from "@/lib/hms/reservation-emails";
import { notifyReservationCancelled } from "@/lib/hms/notification-rules";
import { REFUND_METHODS } from "@/lib/hms/folio-refunds";
import { offlineMetaSchema, runOfflineAction, type OfflineOutcome } from "@/lib/hms/offline-contract";
import { resyncChannelsAfterOffline } from "@/lib/hms/offline-stays";

/** A cancellation made with no connection is accepted for three days. */
const CANCEL_MAX_AGE_HOURS = 72;

/**
 * GET  /api/hotel/reservations/:id/cancel?slug= — what cancelling now would cost, and the deposits held.
 * POST — cancel it. Waiving the fee or settling a deposit needs a manager (their PIN, or an admin).
 * Offline (plan OF-7): a cancellation can wait on a device; if the guest checked in meanwhile it is not done,
 * and both versions go to Needs attention.
 */

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  const auth = await requireReservationsApi(url.searchParams.get("slug") ?? "");
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const result = await previewCancellation(auth.service, { tenantId: auth.tenant.id, reservationId: id, today: todayDay() });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ...result.preview, isManager: auth.isAdmin });
}

const Body = offlineMetaSchema.extend({
  slug: z.string().min(1),
  reason: z.string().trim().min(1, "Say why the booking is being cancelled.").max(300),
  waiveFee: z.boolean().optional(),
  sendEmail: z.boolean().optional(),
  depositDecisions: z
    .array(z.object({ depositId: z.string().uuid(), action: z.enum(["keep", "refund"]), method: z.enum(REFUND_METHODS).optional(), posReference: z.string().max(60).optional() }))
    .max(20)
    .optional(),
  managerPin: z.string().optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireReservationsApi(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const needsManager = Boolean(body.waiveFee) || (body.depositDecisions?.length ?? 0) > 0;
    if (needsManager && !(await managerApproved(auth, body.managerPin))) {
      return NextResponse.json(
        { error: body.managerPin ? "That manager PIN isn't right." : "Waiving a fee or settling a deposit needs a manager's PIN.", requiresPin: true },
        { status: 403 },
      );
    }

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "rc-reservation-cancel",
      endpoint: "/api/hotel/reservations/[id]/cancel",
      meta: body,
      maxAgeHours: CANCEL_MAX_AGE_HOURS,
      handler: async (ctx): Promise<OfflineOutcome> => {
    const { data: before } = await auth.service
      .schema("hotel")
      .from("reservations")
      .select("confirmation_code,status,checked_in_at,reservation_guests(is_primary,guests(first_name,last_name))")
      .eq("tenant_id", auth.tenant.id)
      .eq("id", id)
      .maybeSingle();
    if (!before) return { refused: "That booking wasn't found.", status: 404 };
    // Already cancelled elsewhere: nothing more to do.
    if (ctx.tookOffline && before.status === "cancelled") return { duplicate: true, result: { alreadyCancelled: true } };
    if (ctx.tookOffline && before.status !== "confirmed") {
      return {
        refused: `Cancellation not saved for ${before.confirmation_code}. This device: cancelled with no connection (${body.reason}). Server: the booking is ${String(before.status).replace("_", " ")}${before.status === "checked_in" ? " (the guest has arrived)" : ""}. Check with the guest.`,
        code: "conflict",
        status: 409,
      };
    }

    const result = await cancelReservation(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: id,
      userId: auth.user.id,
      today: todayDay(),
      reason: body.reason,
      waiveFee: body.waiveFee,
      depositDecisions: body.depositDecisions,
    });
    if (!result.ok) return { refused: result.error, status: 400 };

    type G = { first_name: string; last_name: string };
    const links = (before?.reservation_guests ?? []) as { is_primary: boolean; guests: G | G[] | null }[];
    const primary = links.find((l) => l.is_primary) ?? links[0];
    const guest = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
    await notifyReservationCancelled({
      tenantId: auth.tenant.id,
      guestName: guest ? `${guest.first_name} ${guest.last_name}`.trim() : "Guest",
      confirmationCode: (before?.confirmation_code as string) ?? "",
      entityId: id,
    }).catch(() => undefined);

    let email: { status: string; reason?: string } | null = null;
    if (body.sendEmail !== false) {
      const sent = await sendReservationEmail(auth.service, { tenantId: auth.tenant.id, reservationId: id, kind: "cancellation", userId: auth.user.id });
      email = { status: sent.status, reason: sent.reason };
    }
    if (ctx.tookOffline) await resyncChannelsAfterOffline(auth.service, auth.tenant.id, "offline cancellation synced");
    return { ok: true, entityType: "reservation", entityId: id, result: { fee: result.fee, feeStatus: result.feeStatus, depositErrors: result.depositErrors, email } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    console.error("[reservations cancel]", e);
    return NextResponse.json({ error: "Cancellation failed." }, { status: 500 });
  }
}
