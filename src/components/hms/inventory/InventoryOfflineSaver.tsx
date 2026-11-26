"use client";

import { useEffect, useMemo } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { INV_SNAPSHOT, INV_SNAPSHOT_TTL_MS, type InvSnapshotData } from "@/lib/hms/pwa/offline/inventory-actions";

/**
 * Keeps a saved copy of the item list, stores, last known stock and open counts on this device (with a time to
 * live), so the store keeper can still count and log waste when the signal drops. It draws nothing.
 * Unit costs are never saved.
 */
export function InventoryOfflineSaver({ data }: { data: InvSnapshotData }) {
  const { manager, state } = useOffline();
  const key = useMemo(() => JSON.stringify(data), [data]);
  useEffect(() => {
    if (!manager || !state.ready) return;
    const open = data.counts.length;
    void manager.saveSnapshot(
      INV_SNAPSHOT,
      data,
      {
        title: "Stores",
        lines: [
          `${data.items.length} items in ${data.locations.length} ${data.locations.length === 1 ? "store" : "stores"}`,
          open ? `${open} ${open === 1 ? "count" : "counts"} open for counting` : "No counts open",
        ],
      },
      INV_SNAPSHOT_TTL_MS,
    );
    // The key covers every field of the bundle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, state.ready, key]);
  return null;
}
