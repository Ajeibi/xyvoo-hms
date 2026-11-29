import type { SupabaseClient } from "@supabase/supabase-js";
import { inStoreEan13 } from "@/lib/hms/barcode-ean13";
import { mergeImportUpdate, type ImportPlan, type OutletCategory, type OutletProduct, type OutletProductKind, type ProductInput } from "@/lib/hms/outlet-product-rules";

/*
 * A point of sale's products and categories (migration 20261229110000). Products are archived, never deleted.
 * Every function takes the outlet id and tenant id: callers have already checked the person holds the outlet.
 */

const COLUMNS =
  "id, outlet_id, category_id, name, sku, barcode, kind, unit, sell_price, avg_cost, taxable, reorder_point, lead_days, safety_days, active, updated_at";

/** Only "the table isn't there" (migration not run); a duplicate-key error also names the table's index, so the message alone can't decide. */
export const productsTableMissing = (error: { code?: string; message?: string } | null) =>
  Boolean(
    error &&
      (error.code === "42P01" ||
        error.code === "PGRST205" ||
        (!error.code && /(outlet_products|outlet_product_categories).*(does not exist|could not find)/i.test(error.message ?? ""))),
  );

function toProduct(r: Record<string, unknown>): OutletProduct {
  return {
    id: String(r.id),
    outletId: String(r.outlet_id),
    categoryId: typeof r.category_id === "string" ? r.category_id : null,
    name: String(r.name),
    sku: typeof r.sku === "string" ? r.sku : null,
    barcode: typeof r.barcode === "string" ? r.barcode : null,
    kind: r.kind as OutletProductKind,
    unit: String(r.unit ?? "each"),
    sellPrice: Number(r.sell_price ?? 0),
    avgCost: Number(r.avg_cost ?? 0),
    taxable: r.taxable !== false,
    reorderPoint: r.reorder_point == null ? null : Number(r.reorder_point),
    leadDays: Number(r.lead_days ?? 3),
    safetyDays: Number(r.safety_days ?? 2),
    active: r.active !== false,
    updatedAt: String(r.updated_at ?? ""),
  };
}

const toCategory = (r: Record<string, unknown>): OutletCategory => ({ id: String(r.id), name: String(r.name), sortOrder: Number(r.sort_order ?? 0) });

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

function friendly(error: { code?: string; message?: string; details?: string }): string {
  if (error.code !== "23505" && productsTableMissing(error)) return "Products aren't switched on yet. The database update (20261229110000) hasn't been run.";
  if (error.code === "23505") {
    const what = `${error.message ?? ""} ${error.details ?? ""}`;
    if (/barcode/i.test(what)) return "Another product here already has that barcode.";
    if (/sku/i.test(what)) return "Another product here already has that SKU.";
    if (/categor/i.test(what)) return "There is already a category with that name.";
    return "That would make a duplicate.";
  }
  return error.message ?? "Unable to save.";
}

export async function listOutletCatalog(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
): Promise<{ products: OutletProduct[]; categories: OutletCategory[]; available: boolean }> {
  const [p, c] = await Promise.all([
    service.schema("hotel").from("outlet_products").select(COLUMNS).eq("tenant_id", tenantId).eq("outlet_id", outletId).order("name").limit(5000),
    service.schema("hotel").from("outlet_product_categories").select("id, name, sort_order").eq("tenant_id", tenantId).eq("outlet_id", outletId).order("sort_order").order("name"),
  ]);
  if (productsTableMissing(p.error) || productsTableMissing(c.error)) return { products: [], categories: [], available: false };
  return {
    products: (p.data ?? []).map((r) => toProduct(r as Record<string, unknown>)),
    categories: (c.data ?? []).map((r) => toCategory(r as Record<string, unknown>)),
    available: true,
  };
}

async function categoryBelongs(service: SupabaseClient, tenantId: string, outletId: string, categoryId: string | null | undefined) {
  if (!categoryId) return true;
  const { data } = await service.schema("hotel").from("outlet_product_categories").select("id").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", categoryId).maybeSingle();
  return Boolean(data);
}

const row = (input: ProductInput) => ({
  category_id: input.categoryId ?? null,
  name: input.name,
  sku: input.sku,
  barcode: input.barcode,
  kind: input.kind,
  unit: input.unit,
  sell_price: input.sellPrice,
  avg_cost: input.avgCost,
  taxable: input.taxable,
  reorder_point: input.reorderPoint,
  lead_days: input.leadDays,
  safety_days: input.safetyDays,
});

export async function createOutletProduct(service: SupabaseClient, tenantId: string, outletId: string, userId: string, input: ProductInput): Promise<Result<OutletProduct>> {
  if (!(await categoryBelongs(service, tenantId, outletId, input.categoryId))) return { ok: false, error: "Unknown category." };
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_products")
    .insert({ tenant_id: tenantId, outlet_id: outletId, created_by: userId, ...row(input) })
    .select(COLUMNS)
    .single();
  if (error || !data) return { ok: false, error: friendly(error ?? {}), status: error?.code === "23505" ? 409 : 400 };
  return { ok: true, value: toProduct(data as Record<string, unknown>) };
}

export async function updateOutletProduct(service: SupabaseClient, tenantId: string, outletId: string, productId: string, input: ProductInput): Promise<Result<OutletProduct>> {
  if (!(await categoryBelongs(service, tenantId, outletId, input.categoryId))) return { ok: false, error: "Unknown category." };
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_products")
    .update({ ...row(input), updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", productId)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, error: friendly(error), status: error.code === "23505" ? 409 : 400 };
  if (!data) return { ok: false, error: "Unknown product.", status: 404 };
  return { ok: true, value: toProduct(data as Record<string, unknown>) };
}

export async function setOutletProductActive(service: SupabaseClient, tenantId: string, outletId: string, productId: string, active: boolean): Promise<Result<OutletProduct>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_products")
    .update({ active, updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", productId)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, error: friendly(error) };
  if (!data) return { ok: false, error: "Unknown product.", status: 404 };
  return { ok: true, value: toProduct(data as Record<string, unknown>) };
}

/** A new in-store EAN-13 no product in this outlet has yet. */
export async function unusedInStoreBarcode(service: SupabaseClient, tenantId: string, outletId: string): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = inStoreEan13();
    const { data } = await service.schema("hotel").from("outlet_products").select("id").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("barcode", code).maybeSingle();
    if (!data) return code;
  }
  throw new Error("Could not find a free barcode.");
}

/** Gives every listed product that has no barcode a new in-store one. Returns the updated products. */
export async function assignInStoreBarcodes(service: SupabaseClient, tenantId: string, outletId: string, productIds: string[]): Promise<Result<OutletProduct[]>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_products")
    .select("id, barcode")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .in("id", productIds);
  if (error) return { ok: false, error: friendly(error) };
  const updated: OutletProduct[] = [];
  for (const p of data ?? []) {
    if (p.barcode) continue;
    const code = await unusedInStoreBarcode(service, tenantId, outletId);
    const res = await service
      .schema("hotel")
      .from("outlet_products")
      .update({ barcode: code, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId)
      .eq("id", p.id as string)
      .is("barcode", null)
      .select(COLUMNS)
      .maybeSingle();
    if (res.error) return { ok: false, error: friendly(res.error) };
    if (res.data) updated.push(toProduct(res.data as Record<string, unknown>));
  }
  return { ok: true, value: updated };
}

// --- categories ---------------------------------------------------------------------------------------------

export async function createCategory(service: SupabaseClient, tenantId: string, outletId: string, name: string): Promise<Result<OutletCategory>> {
  const { data: last } = await service.schema("hotel").from("outlet_product_categories").select("sort_order").eq("outlet_id", outletId).order("sort_order", { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_product_categories")
    .insert({ tenant_id: tenantId, outlet_id: outletId, name: name.trim(), sort_order: Number(last?.sort_order ?? -1) + 1 })
    .select("id, name, sort_order")
    .single();
  if (error || !data) return { ok: false, error: friendly(error ?? {}), status: error?.code === "23505" ? 409 : 400 };
  return { ok: true, value: toCategory(data as Record<string, unknown>) };
}

export async function renameCategory(service: SupabaseClient, tenantId: string, outletId: string, categoryId: string, name: string): Promise<Result<OutletCategory>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_product_categories")
    .update({ name: name.trim() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", categoryId)
    .select("id, name, sort_order")
    .maybeSingle();
  if (error) return { ok: false, error: friendly(error), status: error.code === "23505" ? 409 : 400 };
  if (!data) return { ok: false, error: "Unknown category.", status: 404 };
  return { ok: true, value: toCategory(data as Record<string, unknown>) };
}

/** Removes a category; its products stay, with no category. */
export async function deleteCategory(service: SupabaseClient, tenantId: string, outletId: string, categoryId: string): Promise<Result<null>> {
  const { error } = await service.schema("hotel").from("outlet_product_categories").delete().eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", categoryId);
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true, value: null };
}

// --- import -------------------------------------------------------------------------------------------------

/**
 * Applies a plan from planProductImport (re-planned on the server against the current products, never taken
 * from the request as-is). New categories are created first. Rows are written one by one, so a row that fails
 * (for example a barcode taken meanwhile) is reported and the rest still go in.
 */
export async function applyProductImport(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  userId: string,
  plan: ImportPlan,
): Promise<{ created: number; updated: number; failed: { row: number; name: string; error: string }[] }> {
  const { categories, products } = await listOutletCatalog(service, tenantId, outletId);
  const byId = new Map(products.map((p) => [p.id, p]));
  const catId = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c.id]));
  for (const name of plan.newCategories) {
    const res = await createCategory(service, tenantId, outletId, name);
    if (res.ok) catId.set(name.trim().toLowerCase(), res.value.id);
  }
  let created = 0;
  let updated = 0;
  const failed: { row: number; name: string; error: string }[] = [];
  for (const r of plan.rows) {
    if (r.action === "error") continue;
    const categoryId = r.categoryName ? (catId.get(r.categoryName.toLowerCase()) ?? null) : undefined;
    const input: ProductInput = { ...r.input, categoryId };
    const current = r.matchId ? byId.get(r.matchId) : undefined;
    if (r.action === "update" && r.matchId && current) {
      // Only what the row filled in changes; everything else (and the category, when the row has none) stays.
      const merged = mergeImportUpdate(
        {
          name: current.name,
          categoryId: current.categoryId,
          sku: current.sku,
          barcode: current.barcode,
          kind: current.kind,
          unit: current.unit,
          sellPrice: current.sellPrice,
          avgCost: current.avgCost,
          taxable: current.taxable,
          reorderPoint: current.reorderPoint,
          leadDays: current.leadDays,
          safetyDays: current.safetyDays,
        },
        input,
        r.provided,
      );
      if (categoryId !== undefined) merged.categoryId = categoryId;
      const res = await updateOutletProduct(service, tenantId, outletId, r.matchId, merged);
      if (res.ok) updated++;
      else failed.push({ row: r.row, name: r.name, error: res.error });
    } else {
      const res = await createOutletProduct(service, tenantId, outletId, userId, { ...input, categoryId: input.categoryId ?? null });
      if (res.ok) created++;
      else failed.push({ row: r.row, name: r.name, error: res.error });
    }
  }
  return { created, updated, failed };
}

/** Whether the outlet has any products (an outlet with products is paused, not deleted). */
export async function outletHasProducts(service: SupabaseClient, tenantId: string, outletId: string): Promise<boolean> {
  const { count, error } = await service.schema("hotel").from("outlet_products").select("id", { head: true, count: "exact" }).eq("tenant_id", tenantId).eq("outlet_id", outletId);
  return !error && (count ?? 0) > 0;
}
