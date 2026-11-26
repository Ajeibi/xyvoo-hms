import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listStockCounts } from "@/lib/hms/inventory-counts";
import { listItems, listLocations } from "@/lib/hms/inventory-items";
import { getStockLevels } from "@/lib/hms/inventory-stock";
import type { InvSnapshotData } from "@/lib/hms/pwa/offline/inventory-actions";
import { InventoryOfflineSaver } from "@/components/hms/inventory/InventoryOfflineSaver";

/** Loads what a store keeper needs offline and hands it to the saver. Draws nothing. No costs go to the device. */
export async function InventoryOfflineData({ slug, tenantId }: { slug: string; tenantId: string }) {
  const supabase = createServerSupabaseClient();
  const [locations, items, levels, counts] = await Promise.all([
    listLocations(supabase, tenantId),
    listItems(supabase, tenantId, { activeOnly: true, excludeFixedAssets: true }),
    getStockLevels(supabase, tenantId),
    listStockCounts(supabase, tenantId, { status: ["in_progress", "draft"], limit: 20 }),
  ]);
  const itemIds = new Set(items.map((i) => i.id));
  const data: InvSnapshotData = {
    slug,
    locations: locations.filter((l) => l.is_active).map((l) => ({ id: l.id, name: l.name })),
    items: items.map((i) => ({ id: i.id, sku: i.sku, name: i.name, unit: i.unit_of_measure_name })),
    levels: levels.filter((l) => itemIds.has(l.item_id)).map((l) => ({ itemId: l.item_id, locationId: l.location_id, qty: l.qty_on_hand })),
    counts: counts.map((c) => ({
      id: c.id,
      locationId: c.location_id,
      locationName: c.location_name,
      status: c.status,
      lines: c.lines.map((l) => ({ itemId: l.item_id, name: l.item_name, sku: l.item_sku, unit: l.unit_of_measure, systemQty: l.system_qty, countedQty: l.counted_qty })),
    })),
  };
  return <InventoryOfflineSaver data={data} />;
}
