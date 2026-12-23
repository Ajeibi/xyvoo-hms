import { NextResponse } from "next/server";
import { z } from "zod";
import { markFbOrderServed, updateOrderItemKitchenStatus } from "@/lib/hms/fb-orders";
import { judgeKitchenMove, KITCHEN_MAX_ACTION_AGE_HOURS, kitchenStatusBody } from "@/lib/hms/kitchen-offline";
import { runOfflineAction } from "@/lib/hms/offline-contract";
import type { FbKitchenStatus } from "@/lib/hms/fb-types";
import { checkFbOrderItem } from "@/lib/hms/fb-outlet-scope";
import { fbForbidden, requireFbApi } from "../../_lib";
import { stampReadyShift } from "@/lib/hms/shifts/till-shift";

const PatchSchema = z.object({
  slug: z.string().min(1),
  // "voided" is not allowed here: use POST /order-items/[id]/void, which asks for a reason.
  kitchenStatus: z.enum(["pending", "preparing", "ready", "served"]),
});

/**
 * POST: the kitchen's status moves (started, ready, served) in the shape a device can queue and send later
 * (plan section 7). Carries a clientRef (sent twice = applied once), is refused when older than a few hours,
 * stamps the time it was really made and writes the `offline_action_synced` audit line. Clash rule (offline plan
 * section 6): a dish that was cancelled, or someone else already moved past, is dropped with a note to the cook.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = kitchenStatusBody.parse(await req.json());
    const auth = await requireFbApi(body.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const denied = fbForbidden(auth.capabilities, "canUpdateKitchenStatus");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });
    const outside = await checkFbOrderItem(auth.service, auth.tenant.id, auth.outletScope, id);
    if (outside) return NextResponse.json({ error: outside.error }, { status: outside.status });

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: `kitchen-${body.kitchenStatus}`,
      endpoint: "/api/hotel/fb/order-items/[id]",
      meta: body,
      maxAgeHours: KITCHEN_MAX_ACTION_AGE_HOURS,
      handler: async () => {
        const { data: row } = await auth.service
          .schema("hotel")
          .from("fb_order_items")
          .select("id,order_id,name_snapshot,kitchen_status")
          .eq("id", id)
          .eq("tenant_id", auth.tenant.id)
          .maybeSingle();
        const verdict = judgeKitchenMove(
          row ? (row.kitchen_status as string) : null,
          body.kitchenStatus,
          row ? (row.name_snapshot as string) : "This dish",
        );
        if (verdict.kind === "dropped") {
          return { adjusted: verdict.message, entityType: "fb_order_item", entityId: id, result: { dropped: true } };
        }
        if (verdict.kind === "refuse") return { refused: verdict.message };
        if (verdict.kind === "already") {
          return { ok: true, entityType: "fb_order_item", entityId: id, result: { already: true, status: body.kitchenStatus } };
        }
        const result =
          body.kitchenStatus === "served"
            ? await markFbOrderServed(auth.service, auth.tenant.id, row!.order_id as string, auth.user.id, [id])
            : await updateOrderItemKitchenStatus(auth.service, auth.tenant.id, id, body.kitchenStatus as FbKitchenStatus);
        if (result.error) return { refused: result.error };
        if (body.kitchenStatus === "ready") await stampReadyShift(auth.service, auth.tenant.id, id, auth.user.id);
        return { ok: true, entityType: "fb_order_item", entityId: id, result: { status: body.kitchenStatus } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireFbApi(body.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const denied = fbForbidden(auth.capabilities, "canUpdateKitchenStatus");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });
    const outside = await checkFbOrderItem(auth.service, auth.tenant.id, auth.outletScope, id);
    if (outside) return NextResponse.json({ error: outside.error }, { status: outside.status });

    const result = await updateOrderItemKitchenStatus(
      auth.service,
      auth.tenant.id,
      id,
      body.kitchenStatus as FbKitchenStatus,
    );
    if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
    if (body.kitchenStatus === "ready") await stampReadyShift(auth.service, auth.tenant.id, id, auth.user.id);
    return NextResponse.json({ ok: true, item: result.item });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
