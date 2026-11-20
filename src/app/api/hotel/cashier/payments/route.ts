import { NextResponse } from "next/server";
import { z } from "zod";
import { cashierContext, isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { settleFolio } from "@/lib/hms/cashier/payments";

const Leg = z.object({
  method: z.enum(["cash", "pos", "transfer"]),
  amount: z.coerce.number().positive("Enter an amount above zero.").max(1_000_000_000),
  reference: z.string().max(120).optional(),
  posTerminalId: z.string().uuid().nullish(),
});
const Body = z.object({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  legs: z.array(Leg).min(1).max(4),
  note: z.string().max(300).optional(),
  /** One value per attempt, made in the browser when the form opens: sending it twice records the payment once. */
  clientRef: z.string().min(8).max(60),
});

/**
 * POST /api/hotel/cashier/payments — settle a bill with one or more payments (cash, card machine, bank transfer).
 * Needs an open shift. The money is recorded through the shared folio payment function, never taken here.
 */
export async function POST(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, "cashier-folios");
    if (isFailure(auth)) return auth;
    const body = Body.parse(raw);
    const ctx = await cashierContext(auth);
    const r = await settleFolio(auth, ctx.settings, { currency: ctx.currency, hotelName: ctx.hotelName }, { reservationId: body.reservationId, legs: body.legs, note: body.note, clientRef: body.clientRef });
    if (!r.ok) return NextResponse.json({ error: r.error, code: r.code, receipts: r.partial }, { status: r.status });
    return NextResponse.json({ ok: true, receipts: r.receipts, balanceAfter: r.balanceAfter, changeGiven: r.changeGiven, duplicate: r.duplicate });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier payments POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
