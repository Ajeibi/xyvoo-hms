import { NextResponse } from "next/server";
import { FOLIO_WINDOWS } from "@/lib/hms/folio";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { getTenantFolioSettings, insertFolioLine } from "@/lib/hms/folio";
import { notifyLargeChargePosted } from "@/lib/hms/notification-rules";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { AFTER_CHECKOUT_STATUSES, balanceAfterCheckoutMessage } from "@/lib/hms/offline-money";
import { loadFolioPayload, loadReservation } from "../_lib";

const BodySchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  amount: z.coerce.number().positive(),
  description: z.string().min(1).max(200),
  department: z.string().max(60).optional(),
  splitLeg: z.enum(FOLIO_WINDOWS).optional(),
});

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const reservation = await loadReservation(auth, body.reservationId);
    if (!reservation) return NextResponse.json({ error: "Reservation not found." }, { status: 404 });

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "folio-charge",
      endpoint: "/api/hotel/folio/charges",
      meta: body,
      handler: async (ctx) => {
        const splitLeg = body.splitLeg ?? (reservation.settlement_method === "direct_bill" ? "company" : "guest");
        const { line, error } = await insertFolioLine(auth.service, {
          tenantId: auth.tenant.id,
          reservationId: body.reservationId,
          kind: "charge",
          amount: body.amount,
          // The database allows only its listed methods; isBookedStayLine tells this apart from the booked stay.
          method: "system",
          description: body.description,
          department: body.department,
          postedBy: auth.user.id,
          splitLeg,
          // A payer picked by hand stays put; otherwise the stay's routing rules decide (in the database).
          metadata: {
            ...(body.splitLeg ? { window_set: true } : {}),
            ...(body.clientRef ? { client_ref: body.clientRef } : {}),
            ...(ctx.tookOffline && ctx.offlineAt ? { taken_at: ctx.offlineAt.toISOString(), taken_offline: true } : {}),
          },
        });
        if (error || !line) return { refused: error ?? "Could not post charge.", status: 500 };

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "folio_charge_posted",
          entityType: "folio_transaction",
          entityId: line.id,
          after: { amount: body.amount, description: body.description },
        });
        const settings = await getTenantFolioSettings(auth.service, auth.tenant.id);
        if (body.amount >= settings.largeChargeThreshold) {
          await notifyLargeChargePosted({ tenantId: auth.tenant.id, amount: body.amount, description: body.description, entityId: line.id });
        }
        const saved = { entityType: "folio_transaction", entityId: line.id, result: { line } };
        if (ctx.tookOffline && AFTER_CHECKOUT_STATUSES.includes(reservation.status as string)) {
          return { needsAttention: balanceAfterCheckoutMessage(`A charge of ${body.amount.toFixed(2)} (${body.description})`, reservation.folio_number ?? null), ...saved };
        }
        return { ok: true, ...saved };
      },
    });

    if (out.status === 200 && out.body.ok !== false) {
      const payload = await loadFolioPayload(auth, body.reservationId);
      return NextResponse.json({ ...out.body, folio: payload?.folio });
    }
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[folio charges]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
