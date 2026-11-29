import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletManager } from "@/lib/hms/outlet-access";
import { assignInStoreBarcodes } from "@/lib/hms/outlet-products";

/** Gives products with no barcode a new in-store EAN-13 (starting 2), so labels can be printed for them. */

const Schema = z.object({ slug: z.string().min(1), productIds: z.array(z.string().uuid()).min(1).max(500) });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const result = await assignInStoreBarcodes(auth.service, auth.tenant.id, auth.outlet.id, body.productIds);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    if (result.value.length) {
      await recordAudit(auth.service, {
        tenantId: auth.tenant.id,
        action: "outlet_barcodes_generated",
        entityType: "outlet",
        entityId: auth.outlet.id,
        after: { outlet: auth.outlet.name, products: result.value.map((p) => ({ name: p.name, barcode: p.barcode })) },
      });
    }
    return NextResponse.json({ ok: true, products: result.value });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    return NextResponse.json({ error: "Unable to make barcodes." }, { status: 500 });
  }
}
