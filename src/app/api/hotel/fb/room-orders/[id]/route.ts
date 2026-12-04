import { NextResponse } from "next/server";
import { z } from "zod";
import { acceptRoomOrder, declineRoomOrder, deliverRoomOrder } from "@/lib/hms/room-orders/staff-queue";
import { ROOM_ORDER_DECLINE_REASON_MAX } from "@/lib/hms/room-orders/staff-shared";
import { fbForbidden, requireFbApi } from "../../_lib";

/**
 * POST /api/hotel/fb/room-orders/[id] — act on one order from a room (room service plan, RS-6/RS-7):
 * accept (to the kitchen), decline (with the reason the guest sees), or deliver (served, then the
 * bill settled the way the guest chose: room charge, or cash / POS at the door).
 */

const BodySchema = z.discriminatedUnion("action", [
  z.object({ slug: z.string().min(1), action: z.literal("accept") }),
  z.object({
    slug: z.string().min(1),
    action: z.literal("decline"),
    reason: z.string().trim().min(1, "Give the guest a reason.").max(ROOM_ORDER_DECLINE_REASON_MAX, `Keep the reason to ${ROOM_ORDER_DECLINE_REASON_MAX} characters.`),
    managerPin: z.string().max(20).optional(),
  }),
  z.object({
    slug: z.string().min(1),
    action: z.literal("deliver"),
    settle: z.enum(["room", "cash", "pos"]),
    tendered: z.number().nonnegative().max(1_000_000_000).nullable().optional(),
  }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    const body = BodySchema.parse(await req.json());
    const auth = await requireFbApi(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const base = { tenantId: auth.tenant.id, orderId: id, userId: auth.user.id };

    if (body.action === "accept") {
      const denied = fbForbidden(auth.capabilities, "canUsePos");
      if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });
      const result = await acceptRoomOrder(auth.service, base);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
      return NextResponse.json({ ok: true, order: result.order });
    }

    if (body.action === "decline") {
      const denied = fbForbidden(auth.capabilities, "canVoidOrder");
      if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });
      const result = await declineRoomOrder(auth.service, { ...base, role: auth.role, reason: body.reason, managerPin: body.managerPin });
      if (!result.ok) return NextResponse.json({ error: result.error, needsPin: "needsPin" in result ? result.needsPin : undefined }, { status: result.status });
      return NextResponse.json({ ok: true });
    }

    const denied = fbForbidden(auth.capabilities, "canCloseOrder") ?? fbForbidden(auth.capabilities, body.settle === "room" ? "canPostFolio" : "canTakePayment");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });
    const result = await deliverRoomOrder(auth.service, { ...base, settle: body.settle, tendered: body.tendered ?? null });
    if (!result.ok) return NextResponse.json({ error: result.error, delivered: result.delivered ?? false }, { status: result.status });
    return NextResponse.json({ ok: true, order: result.order, settled: result.settled, changeGiven: result.changeGiven });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    console.error("[room orders] staff action failed", e);
    return NextResponse.json({ error: "That didn't work. Try again." }, { status: 500 });
  }
}
