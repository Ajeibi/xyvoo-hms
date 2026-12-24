import { NextResponse } from "next/server";
import { z } from "zod";
import { holdForManager } from "@/lib/hms/manager/spend";
import { tellManager } from "@/lib/hms/manager/notices";
import { cashierContext, isFailure, requireApproval, requireCashier } from "@/lib/hms/cashier/auth";
import { addAdjustment, addShiftEvent, closeShift, getHandover, getOpenShift, getShiftById, openShift, reviewShift, shiftFigures } from "@/lib/hms/cashier/shifts";
import type { HmsSectionKey } from "@/lib/hms/department-access";
import { loadShiftSettings, openDeskDrawer } from "@/lib/hms/shifts/money-shift";

/** The Cashier, the Front Desk and Events work their money shifts on the same engine and screens. */
const SHIFT_SECTIONS: HmsSectionKey[] = ["cashier-shifts", "frontdesk", "events"];

/**
 * GET  /api/hotel/cashier/shift?slug=            the caller's shift (figures, events), the handover and the hotel's settings
 * POST /api/hotel/cashier/shift                  { action: open | event | close | adjust | review, ... }
 * Every action checks the session, the hotel and the cashier-shifts section on the server.
 */

export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = await requireCashier(url.searchParams.get("slug"), SHIFT_SECTIONS);
  if (isFailure(auth)) return auth;
  const shared = url.searchParams.get("place") === "desk" && (await loadShiftSettings(auth.service, auth.tenant.id)).sharedDeskDrawer;
  const [ctx, shift, handover, drawer] = await Promise.all([
    cashierContext(auth),
    getOpenShift(auth.service, auth.tenant.id, auth.user.id),
    getHandover(auth.service, auth.tenant.id, { desk: shared }),
    shared ? openDeskDrawer(auth.service, auth.tenant.id) : Promise.resolve(null),
  ]);
  return NextResponse.json({
    shift: shift ? await shiftFigures(auth.service, shift) : null,
    handover,
    sharedDeskDrawer: shared,
    deskDrawerHolder: drawer && drawer.opened_by !== auth.user.id ? ((drawer.opened_by_name as string | null) ?? "Someone") : null,
    suggestedFloat: handover?.amount ?? ctx.settings.defaultOpeningFloat,
    settings: ctx.settings,
    currency: ctx.currency,
  });
}

const Open = z.object({ slug: z.string().min(1), action: z.literal("open"), openingBalance: z.coerce.number().min(0), carriedFromSessionId: z.string().uuid().nullish(), place: z.enum(["desk", "cashier", "events"]).optional() });
const Event = z.object({ slug: z.string().min(1), action: z.literal("event"), kind: z.enum(["paid_in", "paid_out", "drop"]), amount: z.coerce.number().positive(), reason: z.string().min(1).max(200) });
const Close = z.object({
  slug: z.string().min(1),
  action: z.literal("close"),
  shiftId: z.string().uuid().optional(),
  denominations: z.record(z.string(), z.coerce.number().int().min(0).max(100000)),
  other: z.coerce.number().min(0).optional(),
  cardReported: z.coerce.number().min(0).nullish(),
  transferReported: z.coerce.number().min(0).nullish(),
  tickCard: z.boolean().optional(),
  tickTransfer: z.boolean().optional(),
  varianceReason: z.string().max(300).optional(),
  notes: z.string().max(500).optional(),
  /** A manager's PIN: to close someone else's shift, or as the second person the hotel asks for. */
  approvalPin: z.string().max(20).optional(),
});
const Adjust = z.object({ slug: z.string().min(1), action: z.literal("adjust"), shiftId: z.string().uuid(), amount: z.coerce.number(), reason: z.string().min(1).max(300), approvalPin: z.string().max(20).optional() });
const Review = z.object({ slug: z.string().min(1), action: z.literal("review"), shiftId: z.string().uuid(), note: z.string().max(300).optional() });

export async function POST(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, SHIFT_SECTIONS);
    if (isFailure(auth)) return auth;
    const ctx = await cashierContext(auth);

    if (raw.action === "open") {
      const body = Open.parse(raw);
      const r = await openShift(auth, { openingBalance: body.openingBalance, carriedFromSessionId: body.carriedFromSessionId, place: body.place });
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      return NextResponse.json({ ok: true, shift: await shiftFigures(auth.service, r.shift) });
    }

    if (raw.action === "event") {
      const body = Event.parse(raw);
      const shift = body.kind === "paid_out" && body.reason.trim() ? await getOpenShift(auth.service, auth.tenant.id, auth.user.id) : null;
      if (shift) {
        const held = await holdForManager(auth, {
          kind: "till_payout",
          title: body.reason.trim(),
          amount: Math.round(body.amount * 100) / 100,
          currency: ctx.currency,
          detail: [{ label: "Drawer", value: `${auth.actor.name}'s` }],
          payload: { reason: body.reason.trim() },
        });
        if (held) return held.ok ? NextResponse.json({ ok: true, held: true, message: held.message }) : NextResponse.json({ error: held.error }, { status: 409 });
      }
      const r = await addShiftEvent(auth, { kind: body.kind, amount: body.amount, reason: body.reason });
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      return NextResponse.json({ ok: true, shift: r.figures });
    }

    if (raw.action === "close") {
      const body = Close.parse(raw);
      let approver: { userId: string | null; name: string } | null = null;
      // Someone else's shift: the close_shift capability. Heads of department, admins and owners may; a cashier needs a manager's PIN.
      if (body.shiftId) {
        const target = await getShiftById(auth.service, auth.tenant.id, body.shiftId);
        if (!target) return NextResponse.json({ error: "That shift wasn't found." }, { status: 404 });
        if (target.opened_by !== auth.user.id) {
          const a = await requireApproval(auth, "close_shift", body.approvalPin, { id: target.id, text: `closing ${target.opened_by_name ?? "a cashier"}'s shift` });
          if (!a.ok) return a.response;
          approver = a.approver;
        }
      }
      const r = await closeShift(
        auth,
        ctx.settings,
        { shiftId: body.shiftId, denominations: body.denominations, other: body.other, cardReported: body.cardReported ?? null, transferReported: body.transferReported ?? null, tickCard: body.tickCard, tickTransfer: body.tickTransfer, varianceReason: body.varianceReason, notes: body.notes, secondApproverPin: body.approvalPin },
        approver,
      );
      if (!r.ok) return NextResponse.json({ error: r.error, needsReason: r.needsReason, needsSecondApprover: r.needsSecondApprover }, { status: r.status });
      return NextResponse.json({ ok: true, counted: r.counted, expected: r.expected, variance: r.variance, flagged: r.flagged });
    }

    if (raw.action === "adjust") {
      const body = Adjust.parse(raw);
      const a = await requireApproval(auth, "void", body.approvalPin, { id: body.shiftId, text: "a correction to a closed shift" });
      if (!a.ok) return a.response;
      const r = await addAdjustment(auth, { shiftId: body.shiftId, amount: body.amount, reason: body.reason }, a.approver);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      await tellManager(auth, { type: "charge_voided", what: "Closed shift corrected", amount: body.amount, currency: ctx.currency, reason: body.reason, approvedBy: a.approver?.name, entityType: "cash_float_session", entityId: body.shiftId });
      return NextResponse.json({ ok: true });
    }

    if (raw.action === "review") {
      const body = Review.parse(raw);
      if (!auth.canReview) return NextResponse.json({ error: "Only a manager or Accounts can review a shift." }, { status: 403 });
      const r = await reviewShift(auth, body.shiftId, body.note);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier shift POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
