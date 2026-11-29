import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { cancelPurchase, createPurchase, listPurchases, receivePurchase } from "@/lib/hms/outlet-stock";
import { PurchaseSchema, ReceiveSchema } from "@/lib/hms/outlet-stock-rules";

/*
 * A point of sale's purchases and deliveries. Anyone who holds the outlet can record a delivery that has arrived
 * (new or against an order); placing an order for later and cancelling one is for its HOD or an owner/admin.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ purchases: await listPurchases(auth.service, auth.tenant.id, auth.outlet.id) });
}

const Schema = z.discriminatedUnion("action", [
  PurchaseSchema.extend({ slug: z.string().min(1), action: z.literal("create") }),
  ReceiveSchema.extend({ slug: z.string().min(1), action: z.literal("receive"), purchaseId: z.string().uuid() }),
  z.object({ slug: z.string().min(1), action: z.literal("cancel"), purchaseId: z.string().uuid() }),
]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    // Recording what has arrived is everyday work; ordering for later and cancelling is the HOD's.
    const managerOnly = body.action === "cancel" || (body.action === "create" && !body.receiveNow);
    const auth = managerOnly ? await requireOutletManager(body.slug, id) : await requireOutletApi(body.slug, id, { write: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const actor = { userId: auth.actor.userId, name: auth.actor.name };

    if (body.action === "create") {
      const result = await createPurchase(service, tenant.id, outlet.id, actor, body);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
      await recordAudit(service, {
        tenantId: tenant.id,
        action: body.receiveNow ? "outlet_delivery_recorded" : "outlet_purchase_ordered",
        entityType: "outlet_purchase",
        entityId: result.value.id,
        after: { outlet: outlet.name, reference: result.value.reference, lines: result.value.lines.length, total_cost: result.value.totalCost },
      });
      return NextResponse.json({ ok: true, purchase: result.value });
    }

    const result =
      body.action === "receive"
        ? await receivePurchase(service, tenant.id, outlet.id, actor, body.purchaseId, body.lines)
        : await cancelPurchase(service, tenant.id, outlet.id, body.purchaseId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    const purchase = (await listPurchases(service, tenant.id, outlet.id, 200)).find((p) => p.id === body.purchaseId) ?? null;
    await recordAudit(service, {
      tenantId: tenant.id,
      action: body.action === "receive" ? "outlet_purchase_received" : "outlet_purchase_cancelled",
      entityType: "outlet_purchase",
      entityId: body.purchaseId,
      after: { outlet: outlet.name, reference: purchase?.reference ?? null, total_cost: purchase?.totalCost ?? null },
    });
    return NextResponse.json({ ok: true, purchase });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet purchases]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
