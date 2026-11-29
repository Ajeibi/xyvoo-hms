import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { listSuppliers, saveSupplier, setSupplierActive } from "@/lib/hms/outlet-stock";
import { SupplierSchema } from "@/lib/hms/outlet-stock-rules";

/** A point of sale's own suppliers. Anyone who holds the outlet reads them; its HOD or an owner/admin changes them. */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ suppliers: await listSuppliers(auth.service, auth.tenant.id, auth.outlet.id) });
}

const Schema = z.discriminatedUnion("action", [
  SupplierSchema.extend({ slug: z.string().min(1), action: z.literal("create") }),
  SupplierSchema.extend({ slug: z.string().min(1), action: z.literal("update"), supplierId: z.string().uuid() }),
  z.object({ slug: z.string().min(1), action: z.enum(["archive", "restore"]), supplierId: z.string().uuid() }),
]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const result =
      body.action === "create" || body.action === "update"
        ? await saveSupplier(service, tenant.id, outlet.id, { name: body.name, phone: body.phone, email: body.email, notes: body.notes }, body.action === "update" ? body.supplierId : undefined)
        : await setSupplierActive(service, tenant.id, outlet.id, body.supplierId, body.action === "restore");
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(service, {
      tenantId: tenant.id,
      action: `outlet_supplier_${body.action === "create" ? "created" : body.action === "update" ? "updated" : body.action === "archive" ? "archived" : "restored"}`,
      entityType: "outlet_supplier",
      entityId: result.value.id,
      after: { outlet: outlet.name, name: result.value.name, active: result.value.active },
    });
    return NextResponse.json({ ok: true, supplier: result.value });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet suppliers]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
