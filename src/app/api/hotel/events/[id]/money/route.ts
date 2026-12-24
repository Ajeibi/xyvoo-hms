import { NextResponse } from "next/server";
import { z } from "zod";
import { bodyOf, eventCtx, eventProblem, eventRoute, ownPhotos, zId, zMoney, zName, zPaid, zPin, zText } from "@/lib/hms/events/api";
import { getEvent, type EventCtx } from "@/lib/hms/events/bookings";
import { cancelEvent, chargeDamage, closeEvent, paymentProblem, recordPayment, refund, reopenClosed, reversePayment, saveInspection } from "@/lib/hms/events/money";
import { nairaEvent } from "@/lib/hms/events/shared";
import { EventError } from "@/lib/hms/events/spaces";
import { COST_KINDS, addCost, removeCost } from "@/lib/hms/events/work";
import { expectedCashInFloat } from "@/lib/hms/folio-refunds";
import { tellManager } from "@/lib/hms/manager/notices";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { gatePayment, linkPaymentConfirmation } from "@/lib/hms/payment-confirmation";
import { paymentConfirmationFields } from "@/lib/hms/payment-confirmation-shared";
import { requireMoneyShift } from "@/lib/hms/shifts/money-shift";

/**
 * POST /api/hotel/events/[id]/money - payments, refunds, the caution fee, damage, costs, cancelling and closing.
 * Payments are recorded, never taken. Taking or giving back money needs the person's own open shift.
 */
const act = <T extends string, S extends z.ZodRawShape>(action: T, shape: S) => z.object({ action: z.literal(action), ...shape });
const method = z.enum(["cash", "pos", "transfer"]);
const money = { kind: z.enum(["bill", "caution"]), method, amount: zPaid, reference: zText(120), requestId: zId };
const photos = z.array(z.string().max(500)).max(12).default([]);

const Payment = act("payment", { ...money, ...paymentConfirmationFields });
const Body = z.discriminatedUnion("action", [
  act("refund", { ...money, reason: zName("why the money is going back", 300), pin: zPin }),
  act("reverse", { paymentId: zId, reason: zName("why this payment is wrong", 300), pin: zPin }),
  act("inspection", { state: z.enum(["good", "damaged"]), note: zText(2000), before: photos, after: photos }),
  act("damage", { amount: zPaid, reason: zName("what was damaged", 300), photos }),
  act("cancel", { reason: zName("why it is cancelled", 300), fee: zMoney.nullable().default(null), unpaid: z.enum(["invoice", "waive"]).default("waive"), customerId: zId.nullable().default(null), rooms: z.enum(["keep", "release"]).nullable().default(null), pin: zPin }),
  act("close", { customerId: zId.nullable().default(null), pin: zPin }),
  act("reopen", { reason: zName("why it is being opened again", 300), pin: zPin }),
  act("add_cost", { kind: z.enum(COST_KINDS), description: zName("what the cost was for", 200), amount: zPaid }),
  act("remove_cost", { costId: zId }),
]);

async function shiftOf(ctx: EventCtx) {
  const shift = await requireMoneyShift(ctx.db, ctx.tenantId, ctx.user!.id);
  if (!shift.ok) throw new EventError(shift.error, shift.status, { code: shift.code });
  return shift.session;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params;
  const body = await bodyOf(req);
  if (body.action === "payment") return pay(rawId, body);

  return eventRoute(body.slug, ["events", "events-money"], async (ctx, auth) => {
    const id = zId.parse(rawId);
    const p = Body.parse(body);
    // Taking money in and giving it back is for every desk that takes payments. The rest is for the events team and Accounts.
    if (p.action !== "refund") {
      const allowed = await requireHotelApiSection(String(body.slug), ["events", "accounts"], "Only the events team or Accounts can do this.");
      if ("error" in allowed) throw new EventError(allowed.error ?? "Your role can't do this.", allowed.status);
    }
    switch (p.action) {
      case "refund": {
        const session = await shiftOf(ctx);
        if (p.method === "cash") {
          const inDrawer = await expectedCashInFloat(ctx.db, session as typeof session & { opening_balance: string | number });
          if (p.amount > inDrawer + 0.005) throw new EventError(`Your drawer should have ${nairaEvent(Math.max(0, inDrawer))}, so it can't give back ${nairaEvent(p.amount)}. Use a transfer, or ask for more cash first.`, 409);
        }
        const { action: _a, pin, ...rest } = p;
        void _a;
        const { repeated, ...saved } = await refund(ctx, id, { ...rest, cashSessionId: session.id }, pin);
        if (!repeated) await tellManager(auth, { type: "refund_given", what: p.kind === "bill" ? "Hall booking refund given" : "Caution fee returned", amount: p.amount, currency: ctx.currency, reason: p.reason, entityType: "event", entityId: id });
        return saved;
      }
      case "reverse": await reversePayment(ctx, id, p.paymentId, p.reason, p.pin); return {};
      case "inspection": await saveInspection(ctx, id, { state: p.state, note: p.note, before: ownPhotos(ctx, p.before), after: ownPhotos(ctx, p.after) }); return {};
      case "damage": return await chargeDamage(ctx, id, { amount: p.amount, reason: p.reason, photos: ownPhotos(ctx, p.photos) });
      case "cancel": return await cancelEvent(ctx, id, { reason: p.reason, fee: p.fee, unpaid: p.unpaid, customerId: p.customerId, rooms: p.rooms }, p.pin);
      case "close": return await closeEvent(ctx, id, { customerId: p.customerId }, p.pin);
      case "reopen": await reopenClosed(ctx, id, p.reason, p.pin); return {};
      case "add_cost": await addCost(ctx, id, { kind: p.kind, description: p.description, amount: p.amount }); return {};
      case "remove_cost": await removeCost(ctx, id, p.costId); return {};
    }
  });
}

/** Recording a payment, which the hotel may want accounting to confirm first. */
async function pay(rawId: string, body: Record<string, unknown>) {
  try {
    const auth = await requireHotelApiSection(typeof body.slug === "string" ? body.slug : "", ["events", "events-money"], "Your role can't record event payments.");
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const p = Payment.parse(body);
    const ctx = await eventCtx(auth);
    const e = await getEvent(ctx, zId.parse(rawId));
    const session = await shiftOf(ctx);
    const wrong = paymentProblem(ctx, e, p);
    // A payment sent twice comes back as the first one, so it is not refused for having settled the bill already.
    const repeat = wrong ? (await ctx.db.schema("hotel").from("event_payments").select("id").eq("tenant_id", ctx.tenantId).eq("event_id", e.id).eq("request_id", p.requestId).maybeSingle()).data : null;
    if (wrong && !repeat) throw new EventError(wrong);

    const confirmCtx = { place: "event" as const, guestName: e.customerName, confirmationCode: e.code };
    const reference = p.reference || null;
    const gate = repeat
      ? ({ ok: true, link: null } as const)
      : await gatePayment(ctx.db, {
          tenantId: ctx.tenantId, userId: ctx.user!.id, signedInRole: auth.role, method: p.method, amount: p.amount, reference, tookOffline: false, source: "event_payment",
          ctx: { ...confirmCtx, paymentConfirmationId: p.paymentConfirmationId, confirmationFallback: p.confirmationFallback, fallbackPin: p.fallbackPin },
        });
    if (!gate.ok) return NextResponse.json({ error: gate.error, code: "awaiting_confirmation", confirmation: gate.confirmation }, { status: gate.status });

    const saved = await recordPayment(ctx, e.id, { kind: p.kind, method: p.method, amount: p.amount, reference: p.reference, requestId: p.requestId, cashSessionId: session.id });
    if (gate.link && !saved.repeated) {
      await linkPaymentConfirmation(ctx.db, { tenantId: ctx.tenantId, userId: ctx.user!.id, link: gate.link, source: "event_payment", sourceId: saved.id, method: p.method, amount: p.amount, reference, ctx: confirmCtx });
    }
    return NextResponse.json({ ok: true, ...saved }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return eventProblem(e);
  }
}
