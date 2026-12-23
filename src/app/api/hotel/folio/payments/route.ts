import { NextResponse } from "next/server";
import { FOLIO_WINDOWS } from "@/lib/hms/folio";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { postFolioPayment } from "@/lib/hms/folio-payments";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { checkDeviceReceiptNo, findDoubleEntry, recordLateSale, shiftAt } from "@/lib/hms/offline-money";
import { issueReceipt, type ReceiptRow } from "@/lib/hms/cashier/receipts";
import { loadCashierSettings } from "@/lib/hms/cashier/settings";
import { loadCashierFolio } from "@/lib/hms/cashier/folios";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { gatePayment, linkPaymentConfirmation, stayContext } from "@/lib/hms/payment-confirmation";
import { paymentConfirmationFields } from "@/lib/hms/payment-confirmation-shared";
import { loadFolioPayload, loadReservation } from "../_lib";

const BodySchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  amount: z.coerce.number().positive(),
  method: z.enum(["cash", "pos", "transfer", "direct_bill"]),
  /** Where the desk took it, for the hotel's confirmation rules (CP-12). The checkout dialog sends "checkout". */
  place: z.enum(["guest_bill", "checkout"]).default("guest_bill"),
  ...paymentConfirmationFields,
  /** Which card machine took a Card machine (POS) payment. */
  posTerminalId: z.string().uuid().nullish(),
  reference: z.string().max(120).optional(),
  splitLeg: z.enum(FOLIO_WINDOWS).optional(),
  /** The receipt number the device printed when it took the money offline (RC-D07-0045). */
  deviceReceiptNo: z.string().max(40).optional(),
});

/**
 * Records a payment on a guest's bill. Sent from the folio screen, online or (queued) offline. Money taken
 * offline (offline plan OF-6) keeps the receipt number the device printed, counts in the shift that was open
 * when it was taken, and is flagged when it looks like the same payment taken twice, or when its shift was
 * closed before it synced (a late sale).
 *
 * Accounting confirmation (CP-12): the hotel's rule for this method at the guest bill (or checkout) applies.
 * "Before continuing" refuses with code awaiting_confirmation and the confirmation's status until accounting
 * confirms or the fallback is used; the screen sends the payment again with paymentConfirmationId. Taken offline,
 * it is recorded and goes to accounting as gone-ahead-unconfirmed.
 */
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
      kind: "folio-payment",
      endpoint: "/api/hotel/folio/payments",
      meta: body,
      handler: async (ctx) => {
        const takenAt = ctx.offlineAt ?? new Date();
        // Taken offline: it belongs to the shift that was open then, even if that shift is closed now.
        const shift = ctx.tookOffline ? await shiftAt(auth.service, auth.tenant.id, auth.user.id, takenAt) : null;

        // Accounting confirmation, last before anything is saved.
        const confirmCtx = {
          ...(await stayContext(auth.service, auth.tenant.id, body.reservationId)),
          place: body.place,
          paymentConfirmationId: body.paymentConfirmationId,
          confirmationFallback: body.confirmationFallback,
          fallbackPin: body.fallbackPin,
        };
        const gate = await gatePayment(auth.service, {
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          signedInRole: auth.role,
          method: body.method,
          amount: body.amount,
          reference: body.reference?.trim() || null,
          // Sent from the device's queue (offline, or a send that timed out): nobody is watching a wait
          // panel any more, so it goes ahead and reaches accounting as "went ahead unconfirmed".
          tookOffline: ctx.tookOffline || ctx.offlineAt !== null,
          ctx: confirmCtx,
          source: "folio_payment",
        });
        if (!gate.ok) return { refused: gate.error, code: "awaiting_confirmation", status: gate.status, extra: { confirmation: gate.confirmation } };

        const result = await postFolioPayment(
          auth,
          {
            reservationId: body.reservationId,
            amount: body.amount,
            method: body.method,
            posTerminalId: body.posTerminalId,
            reference: body.reference,
            splitLeg: body.splitLeg,
            clientRef: body.clientRef,
            shiftId: shift?.id ?? null,
            // Live: the person's own shift (or the desk's shared drawer) must be open. From the device's queue it is recorded anyway.
            requireOpenShift: !(ctx.tookOffline || ctx.offlineAt !== null),
            atDesk: true,
            metadata: {
              taken_at: takenAt.toISOString(),
              ...(ctx.tookOffline ? { taken_offline: true } : {}),
              ...(ctx.deviceId ? { device_id: ctx.deviceId } : {}),
            },
          },
          reservation.folio_number,
        );
        if (!result.ok) return { refused: result.error, code: result.code, status: result.status };
        if (result.duplicate) return { duplicate: true, result: { line: result.line } };
        if (gate.link) {
          await linkPaymentConfirmation(auth.service, {
            tenantId: auth.tenant.id,
            userId: auth.user.id,
            link: gate.link,
            source: "folio_payment",
            sourceId: result.line.id,
            method: body.method,
            amount: body.amount,
            reference: body.reference?.trim() || null,
            ctx: confirmCtx,
          });
        }

        const flags: string[] = [];

        // From the device's queue with no shift open then or now: the cash is on the bill but in nobody's drawer count.
        if (body.method === "cash" && !result.shiftId) {
          flags.push(`${body.amount.toFixed(2)} cash was taken with no shift open, so it isn't in any drawer's count. A manager should check where the cash went and add it to a shift with a paid in.`);
        }

        // A receipt for money taken offline, under the number the device printed (if it checks out).
        let receipt: ReceiptRow | null = null;
        if (body.deviceReceiptNo) {
          const check = await checkDeviceReceiptNo(auth.service, auth.tenant.id, ctx.deviceId, body.deviceReceiptNo);
          if (!check.ok) flags.push(`The device printed receipt ${body.deviceReceiptNo}, but ${check.reason}, so the receipt got a register number instead.`);
          const currency = normalizePricingSetup(auth.tenant.pricing_setup).currency;
          const [settings, folio] = await Promise.all([loadCashierSettings(auth.service, auth.tenant.id, currency), loadCashierFolio(auth.service, auth.tenant.id, body.reservationId)]);
          const base = {
            reservationId: body.reservationId,
            folioTransactionId: result.line.id,
            shiftId: result.shiftId,
            folioNumber: reservation.folio_number ?? null,
            guestName: folio?.guestName ?? "Guest",
            roomCode: folio?.room ?? null,
            summary: `Payment towards the bill${reservation.folio_number ? `, folio ${reservation.folio_number}` : ""}${folio?.room ? `, room ${folio.room}` : ""}. Taken offline.`,
            amount: body.amount,
            tendered: null,
            changeGiven: 0,
            method: body.method,
            reference: body.reference ?? null,
            note: null,
            currency,
            hotelName: (auth.tenant as { name?: string | null }).name ?? "",
            footer: settings.receiptFooter,
            prefix: settings.receiptPrefix,
            deviceId: ctx.deviceId,
            takenOfflineAt: takenAt.toISOString(),
          };
          let issued = await issueReceipt(auth, check.ok ? { ...base, receiptNo: body.deviceReceiptNo, deviceCode: check.deviceCode } : base);
          if (!issued.ok && check.ok) {
            flags.push(`Receipt ${body.deviceReceiptNo} couldn't be kept (${issued.error}), so the receipt got a register number instead.`);
            issued = await issueReceipt(auth, base);
          }
          if (issued.ok) receipt = issued.receipt;
          else flags.push(`The payment is on the bill, but its receipt couldn't be issued: ${issued.error}`);
        }

        // The same amount on the same bill within 10 minutes, under another reference: maybe taken twice.
        const twins = await findDoubleEntry(auth.service, auth.tenant.id, body.reservationId, { id: result.line.id, amount: body.amount, takenAt, clientRef: body.clientRef ?? null });
        if (twins.length > 0) {
          flags.push(`Possible double entry: another payment of ${body.amount.toFixed(2)} was recorded on ${reservation.folio_number ? `folio ${reservation.folio_number}` : "this bill"} within 10 minutes. Check it wasn't taken twice; if it was, refund one.`);
        }

        // Its shift closed before it synced: a late sale on that shift and its cash-up.
        if (shift?.closed_at) {
          flags.push(
            await recordLateSale(auth.service, auth.tenant.id, shift, {
              lineId: result.line.id,
              amount: body.amount,
              method: body.method,
              takenAt: takenAt.toISOString(),
              syncedAt: new Date().toISOString(),
              byName: auth.actor.name,
              receiptNo: receipt?.receiptNo ?? null,
            }),
          );
        }

        const saved = { entityType: "folio_transaction", entityId: result.line.id, result: { line: result.line, receipt, possibleDoubleEntry: twins.length > 0, lateSale: Boolean(shift?.closed_at) } };
        return flags.length ? { needsAttention: flags.join(" "), ...saved } : { ok: true, ...saved };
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
    console.error("[folio payments]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
