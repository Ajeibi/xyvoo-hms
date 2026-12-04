import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAuthServerClient } from "@/lib/supabase/auth-server";
import { isActiveHotelAdmin } from "@/lib/hms/membership-role";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import {
  checkFbMenuCategories,
  checkFbMenuItems,
  checkFbOutlet,
  fbOutletScopeFor,
  limitFbConfig,
  type FbOutletScope,
} from "@/lib/hms/fb-outlet-scope";
import {
  isMenuSetupContentOnlyMutation,
  isMenuSetupMetaOnlyMutation,
  loadFbConfig,
  loadMenuContentForAdmin,
  loadMenuForAdmin,
  loadMenuSetupMeta,
  saveMenuSetupBatch,
} from "@/lib/hms/fb-menu";


const UpsertCategorySchema = z.object({
  id: z.string().uuid().optional(),
  outletId: z.string().uuid(),
  name: z.string().min(1).max(80),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
  prepMinutes: z.number().int().min(1).max(240).nullable().optional(),
});

const UpsertItemSchema = z.object({
  id: z.string().uuid().optional(),
  outletId: z.string().uuid(),
  categoryId: z.string().uuid().nullable().optional(),
  stationId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(120),
  price: z.coerce.number().nonnegative(),
  description: z.string().max(300).nullable().optional(),
  sortOrder: z.number().int().optional(),
  isAvailable: z.boolean().optional(),
});

const UpsertOutletSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(80),
  outletType: z.enum(["restaurant", "bar", "room_service"]),
  code: z.string().min(1).max(32).optional(),
  isActive: z.boolean().optional(),
});

const UpsertStationSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(80),
  code: z.string().min(1).max(32).optional(),
  sortOrder: z.number().int().optional(),
});

const UpsertTableSchema = z.object({
  id: z.string().uuid().optional(),
  outletId: z.string().uuid(),
  tableCode: z.string().min(1).max(20),
  covers: z.coerce.number().int().min(1).max(30),
});

const MenuSetupPostSchema = z.object({
  slug: z.string().min(1),
  upsertOutlets: z.array(UpsertOutletSchema).optional().default([]),
  deleteOutletIds: z.array(z.string().uuid()).optional().default([]),
  upsertStations: z.array(UpsertStationSchema).optional().default([]),
  deleteStationIds: z.array(z.string().uuid()).optional().default([]),
  upsertTables: z.array(UpsertTableSchema).optional().default([]),
  deleteTableIds: z.array(z.string().uuid()).optional().default([]),
  upsertCategories: z.array(UpsertCategorySchema).optional().default([]),
  upsertItems: z.array(UpsertItemSchema).optional().default([]),
  deleteCategoryIds: z.array(z.string().uuid()).optional().default([]),
  deleteItemIds: z.array(z.string().uuid()).optional().default([]),
  reorderCategories: z
    .array(z.object({ id: z.string().uuid(), sortOrder: z.number().int() }))
    .optional()
    .default([]),
  reorderItems: z
    .array(z.object({ id: z.string().uuid(), sortOrder: z.number().int() }))
    .optional()
    .default([]),
});

async function canManageMenuSetup(tenantId: string, userId: string) {
  return isActiveHotelAdmin(createServerSupabaseClient(), tenantId, userId);
}

/**
 * The head of a Bar / food point of sale manages its own menu here too (outlets plan, Phase 9): categories and
 * items of its own F&B outlet only, never sections, stations or tables. Returns the outlets they may change.
 */
async function pointOfSaleMenuScope(slug: string): Promise<FbOutletScope | null> {
  const member = await requireHotelApiMember(slug);
  if ("error" in member) return null;
  const scope = await fbOutletScopeFor(member.service, member.tenant.id, member);
  return scope && scope.hod && scope.writable.length > 0 ? scope : null;
}

function limitMenuContent<T extends { categories?: { outlet_id: string }[]; items?: { outlet_id: string }[] }>(data: T, scope: FbOutletScope): T {
  return {
    ...data,
    ...(data.categories ? { categories: data.categories.filter((c) => scope.ids.includes(c.outlet_id)) } : {}),
    ...(data.items ? { items: data.items.filter((i) => scope.ids.includes(i.outlet_id)) } : {}),
  };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get("slug");
    if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });

    const auth = await createSupabaseAuthServerClient();
    const {
      data: { user },
    } = await auth.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const tenant = await getHotelTenantBySlug(slug);
    if (!tenant) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });

    const allowed = await canManageMenuSetup(tenant.id, user.id);
    const posScope = allowed ? null : await pointOfSaleMenuScope(slug);
    if (!allowed && !posScope) {
      return NextResponse.json(
        { error: "Only owner/admin can manage menu setup." },
        { status: 403 },
      );
    }

    const service = createServerSupabaseClient();
    if (posScope) {
      return NextResponse.json(limitFbConfig(await loadFbConfig(service, tenant.id, { seedDefaults: false }), posScope.ids));
    }
    const menu = await loadMenuForAdmin(service, tenant.id);
    return NextResponse.json(menu);
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

export async function POST(req: Request) {
  try {
    const auth = await createSupabaseAuthServerClient();
    const {
      data: { user },
    } = await auth.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = MenuSetupPostSchema.parse(await req.json());
    const tenant = await getHotelTenantBySlug(body.slug);
    if (!tenant) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });

    const allowed = await canManageMenuSetup(tenant.id, user.id);
    const posScope = allowed ? null : await pointOfSaleMenuScope(body.slug);
    if (!allowed && !posScope) {
      return NextResponse.json(
        { error: "Only owner/admin can manage menu setup." },
        { status: 403 },
      );
    }

    const service = createServerSupabaseClient();
    if (posScope) {
      // Only its own categories and items: no sections, stations or tables, nothing of another outlet.
      if (
        body.upsertOutlets.length ||
        body.deleteOutletIds.length ||
        body.upsertStations.length ||
        body.deleteStationIds.length ||
        body.upsertTables.length ||
        body.deleteTableIds.length
      ) {
        return NextResponse.json({ error: "Only an owner or admin can change menu sections, stations or tables." }, { status: 403 });
      }
      const outside =
        [...body.upsertCategories, ...body.upsertItems].map((x) => checkFbOutlet(posScope, x.outletId)).find(Boolean) ??
        (await checkFbMenuCategories(service, tenant.id, posScope, [
          ...body.upsertCategories.flatMap((c) => (c.id ? [c.id] : [])),
          ...body.upsertItems.flatMap((i) => (i.categoryId ? [i.categoryId] : [])),
          ...body.deleteCategoryIds,
          ...body.reorderCategories.map((c) => c.id),
        ])) ??
        (await checkFbMenuItems(service, tenant.id, posScope, [
          ...body.upsertItems.flatMap((i) => (i.id ? [i.id] : [])),
          ...body.deleteItemIds,
          ...body.reorderItems.map((i) => i.id),
        ]));
      if (outside) return NextResponse.json({ error: outside.error }, { status: outside.status });
    }
    const batchPayload = {
      upsertOutlets: body.upsertOutlets,
      deleteOutletIds: body.deleteOutletIds,
      upsertStations: body.upsertStations,
      deleteStationIds: body.deleteStationIds,
      upsertTables: body.upsertTables,
      deleteTableIds: body.deleteTableIds,
      upsertCategories: body.upsertCategories,
      upsertItems: body.upsertItems,
      deleteCategoryIds: body.deleteCategoryIds,
      deleteItemIds: body.deleteItemIds,
      reorderCategories: body.reorderCategories,
      reorderItems: body.reorderItems,
    };

    const result = await saveMenuSetupBatch(service, tenant.id, batchPayload);

    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    if (posScope) {
      const content = await loadMenuContentForAdmin(service, tenant.id);
      return NextResponse.json({ ok: true, partial: "content", ...limitMenuContent(content, posScope) });
    }

    if (isMenuSetupMetaOnlyMutation(batchPayload)) {
      const meta = await loadMenuSetupMeta(service, tenant.id);
      return NextResponse.json({ ok: true, partial: "meta", ...meta });
    }

    if (isMenuSetupContentOnlyMutation(batchPayload)) {
      const content = await loadMenuContentForAdmin(service, tenant.id);
      return NextResponse.json({ ok: true, partial: "content", ...content });
    }

    const menu = await loadMenuForAdmin(service, tenant.id);
    return NextResponse.json({ ok: true, ...menu });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    if (e instanceof Error) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
