import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiCapability } from "@/lib/hms/hotel-api-auth";
import { postStockCount } from "@/lib/hms/inventory-counts";

const PatchSchema = z.object({ slug: z.string().min(1) });

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiCapability(body.slug, "stock_adjust", INVENTORY_SECTIONS, undefined, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { error } = await postStockCount(auth.service, auth.tenant.id, id, auth.user.id);
    if (error) return NextResponse.json({ error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
