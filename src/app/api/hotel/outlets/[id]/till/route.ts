import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { requireOutletApi } from "@/lib/hms/outlet-access";
import { closeShift, loadOpenShift, loadSales, loadTillProducts, openShift, recordSale, searchInHouseGuests, voidSale } from "@/lib/hms/outlet-till";
import { CloseShiftSchema, OpenShiftSchema, SaleSchema, VoidSchema, checkPayments, receiptNo } from "@/lib/hms/outlet-till-rules";
import { gatePayment, linkPaymentConfirmation, loadPaymentConfirmationRules, type ConfirmLink } from "@/lib/hms/payment-confirmation";
import { isConfirmMethod, modeFor, paymentConfirmationFields } from "@/lib/hms/payment-confirmation-shared";
import { linkTillClosed, linkTillOpened, shiftForOutletSale, stampShift } from "@/lib/hms/shifts/till-shift";

/*
 * The till of a point of sale (outlets plan, Phase 4). Anyone who holds the outlet opens and closes the shift and
 * sells. A discount or a void needs its head of department, or an owner/admin. Payments are recorded, never taken.
 *
 * Accounting confirmation (CP-12): each cash, card machine or transfer leg follows the hotel's rule for this outlet
 * (its own row, else the Outlets row). "Confirm later" (the advice for a till) records the sale and puts the payment
 * in accounting's list. "Before continuing" refuses with code awaiting_confirmation until accounting confirms or the
 * fallback is used; the till sends the sale again with paymentConfirmationId. One such leg per sale.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { service, tenant, outlet } = auth;

  const guests = url.searchParams.get("guests");
  if (guests != null) return NextResponse.json({ guests: await searchInHouseGuests(service, tenant.id, guests.slice(0, 60)) });

  const saleId = url.searchParams.get("sale");
  if (saleId) {
    if (!z.string().uuid().safeParse(saleId).success) return NextResponse.json({ error: "Unknown sale." }, { status: 400 });
    const [sale] = await loadSales(service, tenant.id, outlet.id, { saleId });
    return sale ? NextResponse.json({ sale }) : NextResponse.json({ error: "Unknown sale." }, { status: 404 });
  }

  const shift = await loadOpenShift(service, tenant.id, outlet.id);
  const [products, sales] = await Promise.all([
    loadTillProducts(service, tenant.id, outlet.id),
    shift ? loadSales(service, tenant.id, outlet.id, { shiftId: shift.id, limit: 100 }) : Promise.resolve([]),
  ]);
  return NextResponse.json({ shift, products, sales });
}

const Schema = z.discriminatedUnion("action", [
  OpenShiftSchema.extend({ slug: z.string().min(1), action: z.literal("open") }),
  CloseShiftSchema.extend({ slug: z.string().min(1), action: z.literal("close") }),
  SaleSchema.extend({ slug: z.string().min(1), action: z.literal("sale"), ...paymentConfirmationFields }),
  VoidSchema.extend({ slug: z.string().min(1), action: z.literal("void") }),
]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletApi(body.slug, id, { write: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const actor = { userId: auth.actor.userId, name: auth.actor.name };
    const manager = hasFullHotelAccess(auth.role, auth.departmentRole) || auth.staffLevel === "hod";
    const audit = (action: string, after: Record<string, unknown>) =>
      recordAudit(service, { tenantId: tenant.id, action, entityType: "outlet", entityId: outlet.id, after: { outlet: outlet.name, ...after } });

    if (body.action === "open") {
      const r = await openShift(service, tenant.id, outlet.id, actor, body.openingFloat);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      // The till follows the shift: opening it starts (or joins) the person's shift at this point of sale.
      await linkTillOpened(service, { tenantId: tenant.id, userId: actor.userId, userName: actor.name, kind: "outlet", outletId: outlet.id, tillSessionId: r.value.id });
      await audit("outlet_shift_opened", { opening_float: body.openingFloat });
      return NextResponse.json({ ok: true, shift: r.value });
    }

    if (body.action === "close") {
      const r = await closeShift(service, tenant.id, outlet.id, actor, body);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      await linkTillClosed(service, { tenantId: tenant.id, tillSessionId: r.value.id, by: actor, note: body.note });
      await audit("outlet_shift_closed", { expected_cash: r.value.expectedCash, counted_cash: r.value.countedCash, over_short: r.value.overShort });
      return NextResponse.json({ ok: true, shift: r.value });
    }

    if (body.action === "void") {
      if (!manager) return NextResponse.json({ error: "Only the head of this point of sale can void a sale." }, { status: 403 });
      const r = await voidSale(service, tenant.id, outlet.id, actor, body.saleId, body.reason);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      const [sale] = await loadSales(service, tenant.id, outlet.id, { saleId: body.saleId });
      await audit("outlet_sale_voided", { sale: sale ? receiptNo(sale.number) : body.saleId, total: sale?.total, reason: body.reason });
      return NextResponse.json({ ok: true, sale });
    }

    // A sale.
    if (body.discount > 0 && !manager) return NextResponse.json({ error: "Only the head of this point of sale can give a discount." }, { status: 403 });
    // Accounting confirmation, last before the sale is saved.
    const place = `outlet:${outlet.id}` as const;
    const rules = await loadPaymentConfirmationRules(service, tenant.id);
    const legs = body.payments.filter((p) => p.amount > 0 && isConfirmMethod(p.method));
    const beforeLegs = rules.ready ? legs.filter((p) => modeFor(rules, p.method, place) === "before") : [];
    if (beforeLegs.length > 1) {
      return NextResponse.json({ error: "Only one payment per sale can wait for accounting. Take the rest another way." }, { status: 400 });
    }
    const links: { leg: (typeof legs)[number]; link: ConfirmLink }[] = [];
    for (const leg of legs) {
      const waits = beforeLegs[0] === leg;
      const gate = await gatePayment(service, {
        tenantId: tenant.id,
        userId: actor.userId,
        signedInRole: auth.role,
        method: leg.method,
        amount: leg.amount,
        reference: null,
        tookOffline: false,
        rules,
        source: "outlet_sale",
        ctx: {
          place,
          guestName: outlet.name,
          ...(waits ? { paymentConfirmationId: body.paymentConfirmationId, confirmationFallback: body.confirmationFallback, fallbackPin: body.fallbackPin } : {}),
        },
      });
      if (!gate.ok) return NextResponse.json({ error: gate.error, code: "awaiting_confirmation", confirmation: gate.confirmation }, { status: gate.status });
      if (gate.link) links.push({ leg, link: gate.link });
    }

    const r = await recordSale(service, tenant.id, outlet.id, actor, body);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
    await stampShift(service, "outlet_sales", tenant.id, r.value, await shiftForOutletSale(service, { tenantId: tenant.id, userId: actor.userId, userName: actor.name, outletId: outlet.id }));
    for (const { leg, link } of links) {
      await linkPaymentConfirmation(service, {
        tenantId: tenant.id,
        userId: actor.userId,
        link,
        source: "outlet_sale",
        sourceId: r.value,
        method: leg.method,
        amount: leg.amount,
        reference: null,
        ctx: { place, guestName: outlet.name },
      });
    }
    const [sale] = await loadSales(service, tenant.id, outlet.id, { saleId: r.value });
    if (sale && body.discount > 0) await audit("outlet_sale_discounted", { sale: receiptNo(sale.number), discount: body.discount, total: sale.total });
    const change = checkPayments(sale?.total ?? 0, body.payments).change;
    return NextResponse.json({ ok: true, sale, change });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet till]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
