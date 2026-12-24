import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { createItemType, listItemTypes } from "@/lib/hms/inventory-items";

const QuerySchema = z.object({ slug: z.string().min(1) });

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = QuerySchema.parse({ slug: url.searchParams.get("slug") });

    const auth = await requireHotelApiSection(query.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const itemTypes = await listItemTypes(auth.service, auth.tenant.id);
    return NextResponse.json({ itemTypes });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[inventory/item-types GET]", e);
    return NextResponse.json({ error: "Failed to load item types." }, { status: 500 });
  }
}

const PostSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1).max(60),
  code: z.string().min(1).max(40).optional(),
  sortOrder: z.coerce.number().int().optional(),
  isFixedAsset: z.boolean().optional(),
  isEquipment: z.boolean().optional(),
});

export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { row, error } = await createItemType(auth.service, {
      tenantId: auth.tenant.id,
      name: body.name,
      code: body.code,
      sortOrder: body.sortOrder,
      isFixedAsset: body.isFixedAsset,
      isEquipment: body.isEquipment,
    });
    if (error || !row) {
      return NextResponse.json({ error: error ?? "Could not create item type." }, { status: 400 });
    }

    return NextResponse.json({ itemType: row });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
