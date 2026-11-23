"use client";

import { useEffect, useMemo } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import type { OfflineBundle } from "@/lib/hms/maintenance-page";
import { MT_SNAPSHOT_ORDERS, MT_SNAPSHOT_TTL_MS } from "@/lib/hms/pwa/offline/maintenance-actions";

/**
 * Keeps a saved copy of the open work orders, equipment and rooms on this device (with a time to live), so the
 * app still shows them when the signal drops. It draws nothing. Costs are never saved.
 */
export function MaintenanceOfflineSaver({ slug, bundle }: { slug: string; bundle: OfflineBundle }) {
  const { manager, state } = useOffline();
  const key = useMemo(() => JSON.stringify(bundle), [bundle]);
  useEffect(() => {
    if (!manager || !state.ready) return;
    const lines = bundle.orders.map((o) => `${o.woNumber} · ${o.title} · ${o.status.replace(/_/g, " ")}`);
    void manager.saveSnapshot(
      MT_SNAPSHOT_ORDERS,
      { slug, ...bundle },
      { title: "Work orders", lines: lines.length ? lines : ["No open work orders."] },
      MT_SNAPSHOT_TTL_MS,
    );
    // The key covers every field of the bundle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, state.ready, key]);
  return null;
}
