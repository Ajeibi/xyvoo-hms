import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import {
  HOTEL_PURCHASING_NOT_RUN,
  RequestSchema,
  createOutletRequest,
  hotelPurchasingAvailable,
  listOutletRequests,
  withdrawOutletRequest,
} from "@/lib/hms/outlet-hotel-purchasing";

/*
 * Stock requests from a point of sale the hotel buys for (outlets plan, Phase 6). Anyone who holds the outlet sees
 * them and their status; its HOD (or an owner/admin) asks for stock and withdraws a request not yet ordered.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ requests: await listOutletRequests(auth.service, auth.tenant.id, auth.outlet.id) });
}

const Schema = z.discriminatedUnion("action", [
  RequestSchema.extend({ slug: z.string().min(1), action: z.literal("create") }),
  z.object({ slug: z.string().min(1), action: z.literal("withdraw"), requestId: z.string().uuid() }),
]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    if (!(await hotelPurchasingAvailable(service))) return NextResponse.json({ error: HOTEL_PURCHASING_NOT_RUN }, { status: 409 });
    const actor = { userId: auth.actor.userId, name: auth.actor.name };

    const result = body.action === "create" ? await createOutletRequest(service, tenant.id, outlet, actor, body) : await withdrawOutletRequest(service, tenant.id, outlet.id, body.requestId, actor);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(service, {
      tenantId: tenant.id,
      action: body.action === "create" ? "outlet_request_raised" : "outlet_request_withdrawn",
      entityType: "outlet_purchase_request",
      entityId: result.value.id,
      after: { outlet: outlet.name, reference: result.value.reference, lines: result.value.lines.length },
    });
    return NextResponse.json({ ok: true, request: result.value });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet purchase requests]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
