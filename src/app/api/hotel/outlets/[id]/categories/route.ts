import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletManager } from "@/lib/hms/outlet-access";
import { createCategory, deleteCategory, renameCategory } from "@/lib/hms/outlet-products";

/** A point of sale's product categories. Removing one keeps its products, with no category. */

const Name = z.string().trim().min(1, "Give the category a name.").max(60);
const Schema = z.discriminatedUnion("action", [
  z.object({ slug: z.string().min(1), action: z.literal("create"), name: Name }),
  z.object({ slug: z.string().min(1), action: z.literal("rename"), categoryId: z.string().uuid(), name: Name }),
  z.object({ slug: z.string().min(1), action: z.literal("delete"), categoryId: z.string().uuid() }),
]);

const AUDIT_ACTION = { create: "outlet_category_created", rename: "outlet_category_renamed", delete: "outlet_category_deleted" } as const;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const result =
      body.action === "create"
        ? await createCategory(service, tenant.id, outlet.id, body.name)
        : body.action === "rename"
          ? await renameCategory(service, tenant.id, outlet.id, body.categoryId, body.name)
          : await deleteCategory(service, tenant.id, outlet.id, body.categoryId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(service, {
      tenantId: tenant.id,
      action: AUDIT_ACTION[body.action],
      entityType: "outlet",
      entityId: outlet.id,
      after: { outlet: outlet.name, category: "name" in body ? body.name : body.categoryId },
    });
    return NextResponse.json({ ok: true, category: result.value });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet categories]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
