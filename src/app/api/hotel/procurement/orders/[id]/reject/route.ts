import { NextResponse } from "next/server";
import { z } from "zod";
import { PROCUREMENT_DENIED, PROCUREMENT_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { isManager } from "@/lib/hms/manager/spend";
import { rejectPurchaseOrder } from "@/lib/hms/procurement-orders";

const PatchSchema = z.object({ slug: z.string().min(1), reason: z.string().min(1).max(500) });

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, PROCUREMENT_SECTIONS, PROCUREMENT_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    if (!isManager(auth)) return NextResponse.json({ error: "Only the general manager or the owner can do this." }, { status: 403 });
    const { error } = await rejectPurchaseOrder(auth.service, auth.tenant.id, id, auth.user.id, body.reason);
    if (error) return NextResponse.json({ error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
