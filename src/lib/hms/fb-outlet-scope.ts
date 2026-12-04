import type { SupabaseClient } from "@supabase/supabase-js";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { isOutletKey, outletIdFromKey } from "@/lib/hms/outlet-keys";
import { loadOutlets } from "@/lib/hms/outlets";
import type { FbRoleCapabilities } from "@/lib/hms/fb-rbac";

/*
 * Which F&B outlets a login may see (outlets plan, Phase 9). A "Bar / food" point of sale runs on its own
 * hotel.fb_outlets row (hotel.outlets.fb_outlet_id). A login that holds only point-of-sale departments sees just
 * the F&B outlets of the Bar / food points of sale it holds: their POS, orders, menu and cash-up, nothing else.
 *
 * null = no limit, as before Phase 9: owners, admins and every hotel department (F&B Staff, Kitchen, merges).
 * A paused point of sale: its staff get nothing; its HOD may still read (`ids`) but not change (`writable`).
 */

export type FbOutletScope = {
  /** F&B outlets this login may read. */
  ids: string[];
  /** F&B outlets this login may sell from or change (not paused). */
  writable: string[];
  /** Head of at least one of these points of sale (may change its menu and see expected cash). */
  hod: boolean;
};

type Who = { role: string; departmentRole: string | null; departmentRoles: readonly string[]; staffLevel?: string | null };

export async function fbOutletScopeFor(service: SupabaseClient, tenantId: string, who: Who): Promise<FbOutletScope | null> {
  if (hasFullHotelAccess(who.role, who.departmentRole)) return null;
  const held = who.departmentRoles;
  // Any hotel department (F&B Staff, Kitchen, Housekeeping...) keeps today's rules.
  if (held.length === 0 || held.some((d) => !isOutletKey(d))) return null;

  const heldIds = new Set(held.map((d) => outletIdFromKey(d)).filter((id): id is string => Boolean(id)));
  const hod = who.staffLevel === "hod";
  const ids: string[] = [];
  const writable: string[] = [];
  for (const o of await loadOutlets(tenantId, service)) {
    if (!heldIds.has(o.id) || o.template !== "fnb" || !o.fbOutletId) continue;
    if (o.status === "paused") {
      if (hod) ids.push(o.fbOutletId);
      continue;
    }
    ids.push(o.fbOutletId);
    writable.push(o.fbOutletId);
  }
  return { ids, writable, hod };
}

/** What a Bar / food point-of-sale login may do, on its own F&B outlet only (the routes check the outlet). */
export function scopedFbCapabilities(scope: FbOutletScope): FbRoleCapabilities {
  const any = scope.ids.length > 0;
  return {
    canConfigure: any && scope.hod,
    canUsePos: any,
    // A pool bar has no kitchen screen: its own staff mark their drinks and snacks ready.
    canViewKitchenBoard: false,
    canUpdateKitchenStatus: any,
    canEightySix: any,
    canCloseOrder: any,
    canPostFolio: any,
    canTakePayment: any,
    canVoidOrder: any,
    hidePrices: false,
  };
}

export const inFbScope = (scope: FbOutletScope | null, fbOutletId: string | null | undefined) =>
  scope === null || (Boolean(fbOutletId) && scope.ids.includes(fbOutletId as string));

export const writableInFbScope = (scope: FbOutletScope | null, fbOutletId: string | null | undefined) =>
  scope === null || (Boolean(fbOutletId) && scope.writable.includes(fbOutletId as string));

const NOT_YOURS = { error: "That isn't part of your point of sale.", status: 404 as const };
const PAUSED = { error: "This point of sale is paused. Nothing can be changed until it is switched back on.", status: 409 as const };

/** Refuses an F&B outlet the login may not use (write: also refuses a paused one). */
export function checkFbOutlet(scope: FbOutletScope | null, fbOutletId: string | null | undefined, write = true) {
  if (!inFbScope(scope, fbOutletId)) return NOT_YOURS;
  if (write && !writableInFbScope(scope, fbOutletId)) return PAUSED;
  return null;
}

export async function fbOrderOutletId(service: SupabaseClient, tenantId: string, orderId: string): Promise<string | null> {
  const { data } = await service.schema("hotel").from("fb_orders").select("outlet_id").eq("tenant_id", tenantId).eq("id", orderId).maybeSingle();
  return (data?.outlet_id as string | undefined) ?? null;
}

/** Refuses an order outside the login's F&B outlets. No query when there is no limit. */
export async function checkFbOrder(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, orderId: string, write = true) {
  if (scope === null) return null;
  return checkFbOutlet(scope, await fbOrderOutletId(service, tenantId, orderId), write);
}

export async function checkFbOrderItem(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, itemId: string, write = true) {
  if (scope === null) return null;
  const { data } = await service.schema("hotel").from("fb_order_items").select("order_id").eq("tenant_id", tenantId).eq("id", itemId).maybeSingle();
  if (!data?.order_id) return NOT_YOURS;
  return checkFbOrder(service, tenantId, scope, data.order_id as string, write);
}

export async function checkFbTable(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, tableId: string) {
  if (scope === null) return null;
  const { data } = await service.schema("hotel").from("fb_tables").select("outlet_id").eq("tenant_id", tenantId).eq("id", tableId).maybeSingle();
  return checkFbOutlet(scope, (data?.outlet_id as string | undefined) ?? null);
}

export async function checkFbMenuItems(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, itemIds: string[], write = true) {
  if (scope === null || itemIds.length === 0) return null;
  const unique = [...new Set(itemIds)];
  const { data } = await service.schema("hotel").from("fb_menu_items").select("id,outlet_id").eq("tenant_id", tenantId).in("id", unique);
  if ((data ?? []).length !== unique.length) return NOT_YOURS;
  for (const row of data ?? []) {
    const denied = checkFbOutlet(scope, row.outlet_id as string, write);
    if (denied) return denied;
  }
  return null;
}

export async function checkFbMenuCategories(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, categoryIds: string[]) {
  if (scope === null || categoryIds.length === 0) return null;
  const unique = [...new Set(categoryIds)];
  const { data } = await service.schema("hotel").from("fb_menu_categories").select("id,outlet_id").eq("tenant_id", tenantId).in("id", unique);
  if ((data ?? []).length !== unique.length) return NOT_YOURS;
  for (const row of data ?? []) {
    const denied = checkFbOutlet(scope, row.outlet_id as string);
    if (denied) return denied;
  }
  return null;
}

export async function checkFbCashSession(service: SupabaseClient, tenantId: string, scope: FbOutletScope | null, sessionId: string, write = true) {
  if (scope === null) return null;
  const { data } = await service.schema("hotel").from("fb_cash_sessions").select("outlet_id").eq("tenant_id", tenantId).eq("id", sessionId).maybeSingle();
  return checkFbOutlet(scope, (data?.outlet_id as string | undefined) ?? null, write);
}

type ConfigShape = {
  outlets: { id: string }[];
  stations: { id: string }[];
  categories: { outlet_id: string }[];
  items: { id: string; outlet_id: string; station_id?: string | null }[];
  tables: { outlet_id: string }[];
  modifierGroups: { id: string }[];
  modifierLinks: { menu_item_id: string; group_id: string }[];
  priceRules: { outlet_id: string | null }[];
};

/** The F&B set-up cut down to the given outlets: their menu, tables, choices and price rules only. */
export function limitFbConfig<T extends ConfigShape>(config: T, outletIds: readonly string[]): T {
  const keep = new Set(outletIds);
  const items = config.items.filter((i) => keep.has(i.outlet_id));
  const itemIds = new Set(items.map((i) => i.id));
  const modifierLinks = config.modifierLinks.filter((l) => itemIds.has(l.menu_item_id));
  const groupIds = new Set(modifierLinks.map((l) => l.group_id));
  const stationIds = new Set(items.map((i) => i.station_id).filter(Boolean));
  return {
    ...config,
    outlets: config.outlets.filter((o) => keep.has(o.id)),
    stations: config.stations.filter((s) => stationIds.has(s.id)),
    categories: config.categories.filter((c) => keep.has(c.outlet_id)),
    items,
    tables: config.tables.filter((t) => keep.has(t.outlet_id)),
    modifierGroups: config.modifierGroups.filter((g) => groupIds.has(g.id)),
    modifierLinks,
    priceRules: config.priceRules.filter((r) => r.outlet_id === null || keep.has(r.outlet_id)),
  };
}

/** F&B outlets that belong to a Bar / food point of sale (a bar with no kitchen screen). */
export async function pointOfSaleFbOutletIds(tenantId: string, service?: SupabaseClient): Promise<Set<string>> {
  const rows = await loadOutlets(tenantId, service);
  return new Set(rows.filter((o) => o.template === "fnb" && o.fbOutletId).map((o) => o.fbOutletId as string));
}

/**
 * A Bar / food point of sale makes what it sells on the spot, with no kitchen screen: anything sent from its
 * till is ready at once, so its staff can serve, take payment and close the bill. Other F&B outlets: unchanged.
 */
export async function readyPointOfSaleItems(
  service: SupabaseClient,
  tenantId: string,
  orderId: string,
  markReady: (itemId: string) => Promise<unknown>,
) {
  const outletId = await fbOrderOutletId(service, tenantId, orderId);
  if (!outletId || !(await pointOfSaleFbOutletIds(tenantId, service)).has(outletId)) return false;
  const { data } = await service
    .schema("hotel")
    .from("fb_order_items")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("order_id", orderId)
    .not("fired_at", "is", null)
    .in("kitchen_status", ["pending", "preparing"]);
  for (const row of data ?? []) await markReady(row.id as string);
  return (data ?? []).length > 0;
}
