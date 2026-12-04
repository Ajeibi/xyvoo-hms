import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import {
  HOTEL_PURCHASING_NOT_RUN,
  OrderFromRequestSchema,
  createPoFromOutletRequest,
  declineOutletRequest,
  hotelPurchasingAvailable,
  listOutletRequestsForProcurement,
} from "@/lib/hms/outlet-hotel-purchasing";

/*
 * Procurement's side of outlet hotel purchasing (outlets plan, Phase 6): requests from points of sale the hotel buys
 * for, turned into a "deliver to outlet" purchase order or declined. Procurement sections only: an outlet login can't
 * order or decline its own request.
 */

const SECTIONS = ["procurement-requisitions" as const];
const DENIED = "Only the purchasing team can order or decline these requests.";

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireHotelApiSection(slug, SECTIONS, DENIED);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ requests: await listOutletRequestsForProcurement(auth.service, auth.tenant.id) });
}

const Schema = z.discriminatedUnion("action", [
  OrderFromRequestSchema.extend({ slug: z.string().min(1), action: z.literal("order") }),
  z.object({ slug: z.string().min(1), action: z.literal("decline"), requestId: z.string().uuid(), reason: z.string().trim().min(1, "Say why it is declined.").max(500) }),
]);

export async function POST(req: Request) {
  try {
    const body = Schema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, SECTIONS, DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!(await hotelPurchasingAvailable(auth.service))) return NextResponse.json({ error: HOTEL_PURCHASING_NOT_RUN }, { status: 409 });
    const actor = { userId: auth.actor.userId, name: auth.actor.name };

    if (body.action === "order") {
      const r = await createPoFromOutletRequest(auth.service, auth.tenant.id, actor, body);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      return NextResponse.json({ ok: true, ...r.value });
    }
    const r = await declineOutletRequest(auth.service, auth.tenant.id, actor, body.requestId, body.reason);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[procurement/outlet-requests]", e);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
