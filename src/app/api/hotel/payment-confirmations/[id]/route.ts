import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import {
  confirmationStatus,
  confirmerOf,
  decidePaymentConfirmation,
  loadPaymentConfirmationRules,
  settleRejections,
} from "@/lib/hms/payment-confirmation";
import { canConfirmPayments } from "@/lib/hms/payment-confirmation-shared";

/*
 * GET  ?slug=   where a payment stands; the desk polls this while it waits (CP-9).
 * POST          accounting confirms, rejects (with a reason) or marks a rejection settled (CP-8, CP-10).
 */

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
  const status = await confirmationStatus(auth.service, auth.tenant.id, id);
  if (!status) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
  return NextResponse.json({ confirmation: status });
}

const DecideSchema = z.object({
  slug: z.string().min(1),
  action: z.enum(["confirm", "reject", "settle"]),
  reason: z.string().trim().max(300).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = DecideSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Payment not found." }, { status: 404 });

    const rules = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
    if (!rules.ready) return NextResponse.json({ error: "Payment confirmation isn't set up yet: the database update for it hasn't been run." }, { status: 503 });
    const person = await confirmerOf(auth.service, auth.tenant.id, auth.user.id);
    if (!canConfirmPayments(rules, person)) {
      return NextResponse.json({ error: "Only the people the hotel chose can confirm payments. Ask accounting or an admin." }, { status: 403 });
    }

    if (body.action === "settle") {
      const n = await settleRejections(auth.service, { tenantId: auth.tenant.id, userId: auth.user.id, id });
      if (!n) return NextResponse.json({ error: "Nothing to settle: it isn't a rejected payment, or it was settled already." }, { status: 409 });
      return NextResponse.json({ ok: true, settled: true });
    }

    const out = await decidePaymentConfirmation(auth.service, {
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      id,
      action: body.action,
      reason: body.reason,
    });
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status });
    return NextResponse.json(out);
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the request." }, { status: 400 });
    console.error("[payment-confirmations POST]", e);
    return NextResponse.json({ error: "Could not save that." }, { status: 500 });
  }
}
