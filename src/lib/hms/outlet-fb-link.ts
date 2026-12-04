import type { SupabaseClient } from "@supabase/supabase-js";
import type { OutletRow } from "@/lib/hms/outlets";

/*
 * A "Bar / food" point of sale runs on the restaurant and bar system through its own hotel.fb_outlets row,
 * linked by hotel.outlets.fb_outlet_id (outlets plan, Phase 9). Its menu, tables, orders and cash-up hang off that
 * row, so its logins see only it (fb-outlet-scope.ts). The name and paused/active state follow the outlet.
 */

/** Creates and links the F&B outlet of a Bar / food point of sale that has none yet. Other outlets: unchanged. */
export async function linkFbOutlet(service: SupabaseClient, tenantId: string, outlet: OutletRow): Promise<OutletRow> {
  if (outlet.template !== "fnb" || outlet.fbOutletId) return outlet;
  let fbOutletId: string | null = null;
  for (const code of [`pos_${outlet.id.slice(0, 8)}`, `pos_${outlet.id}`]) {
    const { data, error } = await service
      .schema("hotel")
      .from("fb_outlets")
      .insert({ tenant_id: tenantId, code, name: outlet.name, outlet_type: "bar", is_active: outlet.status === "active" })
      .select("id")
      .single();
    if (data?.id) {
      fbOutletId = data.id as string;
      break;
    }
    if (error?.code !== "23505") break;
  }
  if (!fbOutletId) return outlet;
  // Only while still unlinked, so two requests at once can't both link.
  const { data: linked } = await service
    .schema("hotel")
    .from("outlets")
    .update({ fb_outlet_id: fbOutletId })
    .eq("tenant_id", tenantId)
    .eq("id", outlet.id)
    .is("fb_outlet_id", null)
    .select("fb_outlet_id")
    .maybeSingle();
  if (linked?.fb_outlet_id === fbOutletId) return { ...outlet, fbOutletId };
  // Someone else linked it first: drop the spare and use theirs.
  await service.schema("hotel").from("fb_outlets").delete().eq("tenant_id", tenantId).eq("id", fbOutletId);
  const { data: current } = await service.schema("hotel").from("outlets").select("fb_outlet_id").eq("tenant_id", tenantId).eq("id", outlet.id).maybeSingle();
  return { ...outlet, fbOutletId: (current?.fb_outlet_id as string | null) ?? null };
}

/** Renaming or pausing the point of sale carries through to its F&B outlet (paused = not on the POS or guest menu). */
export async function syncFbOutlet(service: SupabaseClient, tenantId: string, outlet: OutletRow) {
  if (outlet.template !== "fnb" || !outlet.fbOutletId) return;
  await service
    .schema("hotel")
    .from("fb_outlets")
    .update({ name: outlet.name, is_active: outlet.status === "active" })
    .eq("tenant_id", tenantId)
    .eq("id", outlet.fbOutletId);
}

/** Whether the F&B outlet has any order (then the point of sale is paused, never deleted). */
export async function fbOutletHasOrders(service: SupabaseClient, tenantId: string, fbOutletId: string) {
  const { count } = await service
    .schema("hotel")
    .from("fb_orders")
    .select("id", { head: true, count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", fbOutletId);
  return (count ?? 0) > 0;
}

/** Removes the F&B outlet of a deleted point of sale (its menu and tables go with it; it has no orders). */
export async function deleteFbOutlet(service: SupabaseClient, tenantId: string, fbOutletId: string) {
  const { error } = await service.schema("hotel").from("fb_outlets").delete().eq("tenant_id", tenantId).eq("id", fbOutletId);
  return error ? error.message : null;
}
