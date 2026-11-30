import type { SupabaseClient } from "@supabase/supabase-js";

// The starting lists every hotel gets for Inventory: units of measure, item types and store types.
// The same values the lookup-tables migration gave hotels that existed when it ran, so a hotel
// created later starts with them too. They stay editable in Inventory > Settings.

const UNITS: [name: string, code: string][] = [
  ["Piece", "piece"], ["Kg", "kg"], ["g", "g"], ["Litre", "litre"], ["ml", "ml"], ["Box", "box"], ["Pack", "pack"],
  ["Roll", "roll"], ["Bottle", "bottle"], ["Can", "can"], ["Carton", "carton"], ["Pair", "pair"], ["Set", "set"],
];

const ITEM_TYPES: { name: string; code: string; is_fixed_asset?: boolean; is_equipment?: boolean }[] = [
  { name: "Consumable", code: "consumable" },
  { name: "Linen", code: "linen", is_equipment: true },
  { name: "Guest amenity", code: "amenity" },
  { name: "Beverage", code: "beverage" },
  { name: "Food", code: "food" },
  { name: "Engineering spare", code: "engineering_spare" },
  { name: "Asset", code: "asset", is_fixed_asset: true },
  { name: "Other", code: "other" },
  { name: "Operating Equipment", code: "operating_equipment", is_equipment: true },
];

const LOCATION_TYPES: [name: string, code: string][] = [
  ["Main Store", "main_store"], ["Kitchen Store", "kitchen_store"], ["Bar Store", "bar_store"],
  ["Housekeeping Store", "housekeeping_store"], ["Engineering Store", "engineering_store"], ["Other", "other"],
];

/**
 * Gives a hotel the default Inventory lists. Safe to call more than once: a code the hotel already
 * has (including one it renamed) is left as it is. Returns the first error, if any.
 */
export async function ensureInventoryDefaults(service: SupabaseClient, tenantId: string): Promise<string | null> {
  const h = () => service.schema("hotel");
  const opts = { onConflict: "tenant_id,code", ignoreDuplicates: true };
  const results = await Promise.all([
    h().from("inventory_units").upsert(UNITS.map(([name, code], i) => ({ tenant_id: tenantId, name, code, sort_order: i })), opts),
    h().from("inventory_item_types").upsert(
      ITEM_TYPES.map((t, i) => ({
        tenant_id: tenantId,
        name: t.name,
        code: t.code,
        sort_order: i,
        is_fixed_asset: t.is_fixed_asset ?? false,
        is_equipment: t.is_equipment ?? false,
      })),
      opts,
    ),
    h().from("inventory_location_types").upsert(LOCATION_TYPES.map(([name, code], i) => ({ tenant_id: tenantId, name, code, sort_order: i })), opts),
  ]);
  return results.find((r) => r.error)?.error?.message ?? null;
}
