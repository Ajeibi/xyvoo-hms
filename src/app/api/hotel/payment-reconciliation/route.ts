import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { reachesAnySection } from "@/lib/hms/department-merges";
import { confirmerOf, loadPaymentConfirmationRules } from "@/lib/hms/payment-confirmation";
import { canConfirmPayments } from "@/lib/hms/payment-confirmation-shared";
import { confirmMatched, loadReconciliation, savePosSettlement } from "@/lib/hms/payment-reconciliation";
import { bulkConfirmSchema, posSettlementSchema } from "@/lib/hms/payment-reconciliation-shared";

/*
 * Reconciliation of "confirm later" payments (CP-13).
 * GET  ?slug=&from=&to=                       the payments waiting, each matched or flagged
 * POST {action:"settlement", ...}             enter a card machine's settlement total for a day
 * POST {action:"confirm", ids, from, to}      confirm the picked payments that still match
 */

async function gate(slug: string, mustConfirm: boolean) {
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return { res: NextResponse.json({ error: auth.error }, { status: auth.status }) } as const;
  const rules = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
  const person = await confirmerOf(auth.service, auth.tenant.id, auth.user.id);
  const canConfirm = canConfirmPayments(rules, person);
  const sees =
    canConfirm ||
    reachesAnySection({ membershipRole: auth.role, departmentRole: auth.departmentRole, departmentRoles: auth.departmentRoles }, ["accounts-reconciliation", "accounts-confirmations"]);
  if (!sees || (mustConfirm && !canConfirm)) {
    return {
      res: NextResponse.json(
        { error: mustConfirm ? "Only the people the hotel chose can confirm payments. Ask accounting or an admin." : "Only accounting can reconcile payments." },
        { status: 403 },
      ),
    } as const;
  }
  return { auth, rules, canConfirm } as const;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const g = await gate(url.searchParams.get("slug") ?? "", false);
  if ("res" in g) return g.res;
  const view = await loadReconciliation(g.auth.service, g.auth.tenant.id, { from: url.searchParams.get("from"), to: url.searchParams.get("to") });
  return NextResponse.json({ ...view, ready: view.ready && g.rules.ready, canConfirm: g.canConfirm });
}

const PostSchema = z.discriminatedUnion("action", [
  posSettlementSchema.extend({ action: z.literal("settlement") }),
  bulkConfirmSchema.extend({
    action: z.literal("confirm"),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
]);

export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const g = await gate(body.slug, true);
    if ("res" in g) return g.res;
    if (!g.rules.ready) return NextResponse.json({ error: "Payment confirmation isn't set up yet: the database update for it hasn't been run." }, { status: 503 });

    if (body.action === "settlement") {
      const out = await savePosSettlement(g.auth.service, {
        tenantId: g.auth.tenant.id,
        userId: g.auth.user.id,
        posTerminalId: body.posTerminalId,
        businessDate: body.businessDate,
        total: body.total,
        notes: body.notes,
      });
      if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status });
      return NextResponse.json({ ok: true });
    }

    const out = await confirmMatched(g.auth.service, { tenantId: g.auth.tenant.id, userId: g.auth.user.id, ids: body.ids, from: body.from, to: body.to });
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the request." }, { status: 400 });
    console.error("[payment-reconciliation POST]", e);
    return NextResponse.json({ error: "Could not save that." }, { status: 500 });
  }
}
