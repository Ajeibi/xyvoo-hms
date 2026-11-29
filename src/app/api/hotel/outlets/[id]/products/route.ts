import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { createOutletProduct, listOutletCatalog, setOutletProductActive, updateOutletProduct } from "@/lib/hms/outlet-products";
import { ProductInputSchema } from "@/lib/hms/outlet-product-rules";

/*
 * A point of sale's products. Anyone who holds the outlet reads them (the till needs them); its HOD or an
 * owner/admin adds and changes them. Products are archived, never deleted. Plan: docs/HMS_OUTLETS_PLAN.md (Phase 2).
 */

type Ctx = { params: Promise<{ id: string }> };

const fail = (error: unknown) => {
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
  console.error("[outlet products]", error);
  return NextResponse.json({ error: "Unable to save." }, { status: 500 });
};

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json(await listOutletCatalog(auth.service, auth.tenant.id, auth.outlet.id));
}

const CreateSchema = ProductInputSchema.extend({ slug: z.string().min(1) });

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = CreateSchema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const result = await createOutletProduct(auth.service, auth.tenant.id, auth.outlet.id, auth.user.id, body);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "outlet_product_created",
      entityType: "outlet_product",
      entityId: result.value.id,
      after: { outlet: auth.outlet.name, name: result.value.name, barcode: result.value.barcode, sell_price: result.value.sellPrice, kind: result.value.kind },
    });
    return NextResponse.json({ ok: true, product: result.value });
  } catch (error) {
    return fail(error);
  }
}

const PatchSchema = z.discriminatedUnion("action", [
  ProductInputSchema.extend({ slug: z.string().min(1), productId: z.string().uuid(), action: z.literal("update") }),
  z.object({ slug: z.string().min(1), productId: z.string().uuid(), action: z.enum(["archive", "restore"]) }),
]);

export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { products } = await listOutletCatalog(auth.service, auth.tenant.id, auth.outlet.id);
    const before = products.find((p) => p.id === body.productId);
    if (!before) return NextResponse.json({ error: "Unknown product." }, { status: 404 });

    const result =
      body.action === "update"
        ? await updateOutletProduct(auth.service, auth.tenant.id, auth.outlet.id, body.productId, body)
        : await setOutletProductActive(auth.service, auth.tenant.id, auth.outlet.id, body.productId, body.action === "restore");
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });

    const after = result.value;
    const action =
      body.action === "update"
        ? before.sellPrice !== after.sellPrice
          ? "outlet_product_price_changed"
          : "outlet_product_updated"
        : body.action === "archive"
          ? "outlet_product_archived"
          : "outlet_product_restored";
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action,
      entityType: "outlet_product",
      entityId: after.id,
      before: { name: before.name, barcode: before.barcode, sell_price: before.sellPrice, active: before.active },
      after: { outlet: auth.outlet.name, name: after.name, barcode: after.barcode, sell_price: after.sellPrice, active: after.active },
    });
    return NextResponse.json({ ok: true, product: after });
  } catch (error) {
    return fail(error);
  }
}
