import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { loadMovements, loadStock, recordOpeningStock, recordWaste } from "@/lib/hms/outlet-stock";
import { effectiveReorderPoints } from "@/lib/hms/outlet-cover";
import { OpeningSchema, WasteSchema } from "@/lib/hms/outlet-stock-rules";

/*
 * A point of sale's stock on hand and its movements (anyone who holds the outlet reads them), opening stock and
 * waste (its HOD or an owner/admin). Plan: docs/HMS_OUTLETS_PLAN.md (Phase 3).
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const productId = url.searchParams.get("product");
  if (productId) {
    if (!z.string().uuid().safeParse(productId).success) return NextResponse.json({ error: "Unknown product." }, { status: 400 });
    return NextResponse.json({ movements: await loadMovements(auth.service, auth.tenant.id, auth.outlet.id, productId) });
  }
  return NextResponse.json({ stock: await loadStock(auth.service, auth.tenant.id, auth.outlet.id) });
}

const Schema = z.discriminatedUnion("action", [
  OpeningSchema.extend({ slug: z.string().min(1), action: z.literal("opening") }),
  WasteSchema.extend({ slug: z.string().min(1), action: z.literal("waste") }),
]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const actor = { userId: auth.actor.userId, name: auth.actor.name };
    const result =
      body.action === "opening"
        ? await recordOpeningStock(auth.service, auth.tenant.id, auth.outlet.id, actor, body.lines)
        : await recordWaste(auth.service, auth.tenant.id, auth.outlet.id, actor, body.productId, body.qty, body.reason);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: body.action === "opening" ? "outlet_opening_stock" : "outlet_stock_wasted",
      entityType: "outlet",
      entityId: auth.outlet.id,
      after:
        body.action === "opening"
          ? { outlet: auth.outlet.name, lines: body.lines.length }
          : { outlet: auth.outlet.name, product_id: body.productId, qty: body.qty, reason: body.reason },
    });
    const [stock, points] = await Promise.all([loadStock(auth.service, auth.tenant.id, auth.outlet.id), effectiveReorderPoints(auth.service, auth.tenant.id, auth.outlet.id)]);
    return NextResponse.json({ ok: true, stock: stock.map((s) => ({ ...s, reorderPoint: s.reorderPoint ?? points.get(s.productId) ?? null })) });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet stock]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
