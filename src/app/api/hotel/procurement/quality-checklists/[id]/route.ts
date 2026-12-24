import { NextResponse } from "next/server";
import { z } from "zod";
import { PROCUREMENT_DENIED, PROCUREMENT_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { deleteQualityChecklist } from "@/lib/hms/procurement-quality";

const DeleteSchema = z.object({ slug: z.string().min(1) });

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const query = DeleteSchema.parse({ slug: url.searchParams.get("slug") });
    const auth = await requireHotelApiSection(query.slug, PROCUREMENT_SECTIONS, PROCUREMENT_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { error } = await deleteQualityChecklist(auth.service, auth.tenant.id, id);
    if (error) return NextResponse.json({ error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
