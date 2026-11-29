import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletManager } from "@/lib/hms/outlet-access";
import { applyProductImport, listOutletCatalog } from "@/lib/hms/outlet-products";
import { defaultKindFor, planProductImport } from "@/lib/hms/outlet-product-rules";

/*
 * Product import from a spreadsheet (the screen reads the CSV and sends its rows). `apply: false` returns what
 * would happen; `apply: true` plans again against the current products and saves. Rows are matched by barcode,
 * then SKU.
 */

const Schema = z.object({
  slug: z.string().min(1),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "The file has no rows.").max(2000, "Import at most 2,000 rows at a time."),
  apply: z.boolean().default(false),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { products, categories, available } = await listOutletCatalog(auth.service, auth.tenant.id, auth.outlet.id);
    if (!available) return NextResponse.json({ error: "Products aren't switched on yet. The database update hasn't been run." }, { status: 400 });
    const plan = planProductImport(body.rows, products, categories, defaultKindFor(auth.outlet.template));
    if (!body.apply) return NextResponse.json({ ok: true, plan });

    const result = await applyProductImport(auth.service, auth.tenant.id, auth.outlet.id, auth.user.id, plan);
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "outlet_products_imported",
      entityType: "outlet",
      entityId: auth.outlet.id,
      after: { outlet: auth.outlet.name, created: result.created, updated: result.updated, failed: result.failed.length, skipped: plan.errors },
    });
    return NextResponse.json({ ok: true, plan, result });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet product import]", error);
    return NextResponse.json({ error: "Unable to import." }, { status: 500 });
  }
}
