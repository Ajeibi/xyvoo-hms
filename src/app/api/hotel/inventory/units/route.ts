import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { createUnit, listUnits } from "@/lib/hms/inventory-items";

const QuerySchema = z.object({ slug: z.string().min(1) });

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = QuerySchema.parse({ slug: url.searchParams.get("slug") });

    const auth = await requireHotelApiSection(query.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const units = await listUnits(auth.service, auth.tenant.id);
    return NextResponse.json({ units });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[inventory/units GET]", e);
    return NextResponse.json({ error: "Failed to load units." }, { status: 500 });
  }
}

const PostSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1).max(60),
  code: z.string().min(1).max(40).optional(),
  sortOrder: z.coerce.number().int().optional(),
});

export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { row, error } = await createUnit(auth.service, {
      tenantId: auth.tenant.id,
      name: body.name,
      code: body.code,
      sortOrder: body.sortOrder,
    });
    if (error || !row) {
      return NextResponse.json({ error: error ?? "Could not create unit." }, { status: 400 });
    }

    return NextResponse.json({ unit: row });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
