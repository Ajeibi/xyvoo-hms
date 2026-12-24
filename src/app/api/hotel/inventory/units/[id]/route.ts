import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { deleteUnit, updateUnit } from "@/lib/hms/inventory-items";

const PatchSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1).max(60).optional(),
  sortOrder: z.coerce.number().int().optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { row, error } = await updateUnit(auth.service, auth.tenant.id, id, {
      name: body.name,
      sortOrder: body.sortOrder,
      isActive: body.isActive,
    });
    if (error || !row) {
      return NextResponse.json({ error: error ?? "Could not update unit." }, { status: 400 });
    }

    return NextResponse.json({ unit: row });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

const DeleteSchema = z.object({ slug: z.string().min(1) });

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const body = DeleteSchema.parse({ slug: url.searchParams.get("slug") });
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { error } = await deleteUnit(auth.service, auth.tenant.id, id);
    if (error) return NextResponse.json({ error }, { status: 400 });

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
