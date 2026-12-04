import type { SupabaseClient } from "@supabase/supabase-js";
import { setupProblem, type ServiceSetup, type ServiceSetupInput } from "@/lib/hms/outlet-service-rules";

/*
 * Service set-ups of a point of sale (outlets plan, Phase 8): the time a service sells and the stock it uses up.
 * Reading works before migration 20270107100000 has run (every service then has no set-up and `available` is
 * false). Callers have already checked the person holds the outlet.
 */

export const SERVICES_NOT_RUN = "Time items and used-up stock aren't switched on yet. The database update (20270107100000) hasn't been run.";

const missing = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "42703" || error.code === "PGRST205" || error.code === "PGRST204" || /time_minutes|outlet_product_consumables/.test(error.message ?? "")));

/** Every service set-up of the outlet, by product id (only products that have one). */
export async function loadServiceSetups(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
): Promise<{ available: boolean; setups: Record<string, ServiceSetup> }> {
  const db = service.schema("hotel");
  const [times, uses] = await Promise.all([
    db.from("outlet_products").select("id, time_minutes").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("kind", "service").not("time_minutes", "is", null).limit(5000),
    db.from("outlet_product_consumables").select("service_id, consumable_id, qty").eq("tenant_id", tenantId).eq("outlet_id", outletId).order("created_at").limit(20000),
  ]);
  if (missing(times.error) || missing(uses.error)) return { available: false, setups: {} };
  const setups: Record<string, ServiceSetup> = {};
  const get = (id: string) => (setups[id] ??= { minutes: null, uses: [] });
  for (const t of times.data ?? []) get(String(t.id)).minutes = Number(t.time_minutes);
  for (const u of uses.data ?? []) get(String(u.service_id)).uses.push({ consumableId: String(u.consumable_id), qty: Number(u.qty) });
  return { available: true, setups };
}

/** Minutes of each time item (product id → minutes); empty before the migration has run. */
export async function loadTimeMinutes(service: SupabaseClient, tenantId: string, outletId: string): Promise<Map<string, number>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_products")
    .select("id, time_minutes")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .not("time_minutes", "is", null)
    .limit(5000);
  if (error) return new Map();
  return new Map((data ?? []).map((r) => [String(r.id), Number(r.time_minutes)]));
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

/** Replaces a service's time and used-up items. */
export async function saveServiceSetup(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  productId: string,
  input: ServiceSetupInput,
): Promise<Result<{ before: ServiceSetup; after: ServiceSetup; name: string }>> {
  const db = service.schema("hotel");
  const { data: products, error: pErr } = await db.from("outlet_products").select("id, name, kind").eq("tenant_id", tenantId).eq("outlet_id", outletId).limit(5000);
  if (pErr) return { ok: false, error: pErr.message };
  const list = (products ?? []).map((p) => ({ id: String(p.id), name: String(p.name), kind: String(p.kind) }));
  const problem = setupProblem(productId, input, list);
  if (problem) return { ok: false, error: problem, status: problem === "Unknown product." ? 404 : 400 };

  const { setups, available } = await loadServiceSetups(service, tenantId, outletId);
  if (!available) return { ok: false, error: SERVICES_NOT_RUN, status: 503 };
  const before = setups[productId] ?? { minutes: null, uses: [] };

  const upd = await db.from("outlet_products").update({ time_minutes: input.minutes, updated_at: new Date().toISOString() }).eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", productId);
  if (upd.error) return { ok: false, error: missing(upd.error) ? SERVICES_NOT_RUN : upd.error.message };
  const del = await db.from("outlet_product_consumables").delete().eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("service_id", productId);
  if (del.error) return { ok: false, error: del.error.message };
  if (input.uses.length) {
    const ins = await db
      .from("outlet_product_consumables")
      .insert(input.uses.map((u) => ({ tenant_id: tenantId, outlet_id: outletId, service_id: productId, consumable_id: u.consumableId, qty: u.qty })));
    if (ins.error) return { ok: false, error: ins.error.message };
  }
  const name = list.find((p) => p.id === productId)?.name ?? "";
  return { ok: true, value: { before, after: { minutes: input.minutes, uses: input.uses }, name } };
}
