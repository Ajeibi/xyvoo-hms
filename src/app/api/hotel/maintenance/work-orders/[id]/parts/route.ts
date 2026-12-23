import { NextResponse } from "next/server";
import { z } from "zod";
import { holdForManager } from "@/lib/hms/manager/spend";
import { authMaintenance, fail, isFailure, requireOrderWork } from "@/lib/hms/maintenance-api";
import { addBoughtPart, issuePart, returnPart } from "@/lib/hms/maintenance-parts";

const FromStock = z.object({
  slug: z.string().min(1),
  bought: z.literal(false).optional(),
  itemId: z.string().uuid(),
  locationId: z.string().uuid(),
  qty: z.number().positive().max(100000),
});
// MX-9: a part bought on the spot. The HMS only records how it was paid; it never takes a payment.
const Bought = z.object({
  slug: z.string().min(1),
  bought: z.literal(true),
  description: z.string().trim().min(1, "Describe the part that was bought.").max(200),
  qty: z.number().positive().max(100000),
  unitCost: z.number().min(0).max(100000000),
  supplierName: z.string().trim().max(200).optional().nullable(),
  paidFrom: z.enum(["cash", "payable"]),
});
const Post = z.union([Bought, FromStock]);
const Delete = z.object({ slug: z.string().min(1), partId: z.string().uuid() });

/** POST: take a part out of stock, or add one bought on the spot, for this work order. DELETE: put an unused part back / remove a bought one. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Post.parse(await req.json());
    // MX-5: the order's own technician or the HOD / a manager.
    const a = await authMaintenance(body.slug, "canWorkOwn");
    if (isFailure(a)) return a;
    const refused = await requireOrderWork(a, id);
    if (refused) return refused;
    if (body.bought === true) {
      const { data: order } = await a.auth.service.schema("hotel").from("maintenance_work_orders").select("wo_number, title, status").eq("tenant_id", a.auth.tenant.id).eq("id", id).maybeSingle();
      if (order?.status === "cancelled") return fail("This order was cancelled.");
      const held = await holdForManager(a.auth, {
        kind: "maintenance_purchase",
        title: `${body.qty} × ${body.description}`,
        amount: Math.round(body.qty * body.unitCost * 100) / 100,
        detail: [
          { label: "For", value: order ? `${order.wo_number}: ${order.title}` : "A work order" },
          { label: "Supplier", value: body.supplierName?.trim() || "Not given" },
          { label: "How it is paid", value: body.paidFrom === "cash" ? "Cash" : "Owed to the supplier" },
        ],
        payload: { workOrderId: id, input: { description: body.description, qty: body.qty, unitCost: body.unitCost, supplierName: body.supplierName ?? null, paidFrom: body.paidFrom } },
      });
      if (held) return held.ok ? NextResponse.json({ ok: true, held: true, message: held.message }) : NextResponse.json({ error: held.error }, { status: 409 });
    }
    const r =
      body.bought === true
        ? await addBoughtPart(
            a.auth.service,
            a.auth.tenant.id,
            id,
            { description: body.description, qty: body.qty, unitCost: body.unitCost, supplierName: body.supplierName ?? null, paidFrom: body.paidFrom },
            a.actor,
          )
        : await issuePart(a.auth.service, a.auth.tenant.id, id, body, a.actor);
    if (r.error) return fail(r.error);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return fail(e.issues[0]?.message ?? "Check the details and try again.");
    return fail("Could not add the part.", 500);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Delete.parse(await req.json());
    const a = await authMaintenance(body.slug, "canWorkOwn");
    if (isFailure(a)) return a;
    if (!a.caps.canManage) {
      // Staff put back parts only on their own order: the part must belong to this order, and the order to them.
      const { data: part } = await a.auth.service
        .schema("hotel")
        .from("maintenance_work_order_parts")
        .select("work_order_id")
        .eq("tenant_id", a.auth.tenant.id)
        .eq("id", body.partId)
        .maybeSingle();
      if (!part || part.work_order_id !== id) return fail("That part isn't on this order.", 404);
      const refused = await requireOrderWork(a, id);
      if (refused) return refused;
    }
    const r = await returnPart(a.auth.service, a.auth.tenant.id, body.partId, a.actor);
    if (r.error) return fail(r.error);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return fail(e.issues[0]?.message ?? "Check the details and try again.");
    return fail("Could not return the part.", 500);
  }
}
