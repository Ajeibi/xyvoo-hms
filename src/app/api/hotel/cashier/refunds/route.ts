import { NextResponse } from "next/server";
import { z } from "zod";
import { tellManager } from "@/lib/hms/manager/notices";
import { fetchFolioLines } from "@/lib/hms/folio";
import { recordFolioRefund, REFUND_METHODS } from "@/lib/hms/folio-refunds";
import { recordAudit } from "@/lib/hms/audit";
import { cashierContext, isFailure, requireApproval, requireCashier } from "@/lib/hms/cashier/auth";
import { getOpenShift } from "@/lib/hms/cashier/shifts";
import { loadCashierFolio } from "@/lib/hms/cashier/folios";

const Body = z.object({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  amount: z.coerce.number().positive("Enter an amount above zero."),
  method: z.enum(REFUND_METHODS),
  posReference: z.string().max(60).optional(),
  reason: z.string().min(1, "Say why the money is given back.").max(200),
  approvalPin: z.string().max(20).optional(),
});

/**
 * POST /api/hotel/cashier/refunds — money handed back from an overpaid bill. Reuses the front desk's refund logic.
 * Everyone but an owner or admin needs a manager's PIN, as on the guest's bill; the approver is named in the log.
 */
export async function POST(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, "cashier-folios");
    if (isFailure(auth)) return auth;
    const body = Body.parse(raw);
    const shift = await getOpenShift(auth.service, auth.tenant.id, auth.user.id);
    if (!shift) return NextResponse.json({ error: "Open your shift before you give money back." }, { status: 409 });

    const a = await requireApproval(auth, "refund", body.approvalPin, { id: body.reservationId, text: "a refund" });
    if (!a.ok) return a.response;

    const [ctx, lines] = await Promise.all([cashierContext(auth), fetchFolioLines(auth.service, auth.tenant.id, body.reservationId)]);
    if (lines.length === 0) return NextResponse.json({ error: "That bill wasn't found." }, { status: 404 });
    const result = await recordFolioRefund(auth.service, {
      tenantId: auth.tenant.id,
      reservationId: body.reservationId,
      lines,
      request: { amount: body.amount, method: body.method, posReference: body.posReference, reason: body.reason },
      userId: auth.user.id,
      currency: ctx.currency,
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "folio_refund_recorded", entityType: "folio_transaction", entityId: result.lineId, after: { amount: body.amount, method: body.method, shiftId: shift.id, reason: body.reason, posReference: body.posReference ?? null, approvedBy: a.approver?.name ?? null } });
    await tellManager(auth, { type: "refund_given", what: "Refund given", amount: body.amount, currency: ctx.currency, reason: body.reason, approvedBy: a.approver?.name, entityType: "reservation", entityId: body.reservationId });
    const folio = await loadCashierFolio(auth.service, auth.tenant.id, body.reservationId);
    return NextResponse.json({ ok: true, folio });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier refunds POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
