import { NextResponse } from "next/server";
import { z } from "zod";
import { acknowledgeFbOrdersReady } from "@/lib/hms/fb-orders";
import { checkFbOrder } from "@/lib/hms/fb-outlet-scope";
import { fbForbidden, requireFbApi } from "../../_lib";

const BodySchema = z.object({
  slug: z.string().min(1),
  orderIds: z.array(z.string().uuid()).min(1),
});

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireFbApi(body.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const denied = fbForbidden(auth.capabilities, "canUsePos");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });

    // A point-of-sale login acknowledges only its own outlet's orders; others are left as they are.
    const orderIds: string[] = [];
    for (const orderId of body.orderIds) {
      if (!(await checkFbOrder(auth.service, auth.tenant.id, auth.outletScope, orderId))) orderIds.push(orderId);
    }
    if (orderIds.length === 0) return NextResponse.json({ ok: true });

    const result = await acknowledgeFbOrdersReady(
      auth.service,
      auth.tenant.id,
      orderIds,
    );
    if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
