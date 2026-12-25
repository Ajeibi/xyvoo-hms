"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { applyOverlay, liveRefs } from "@/lib/hms/pwa/offline/overlay";
import { screenLocked } from "@/lib/hms/pwa/device-lock";
import type { OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";

const EMPTY: OutboxItem[] = [];

type Track<T> = { rows: readonly T[]; items: readonly OutboxItem[]; seen: Set<string> };

/**
 * A screen's rows with this device's changes still waiting to sync laid on top (offline plan OF-3).
 * `isPending(key)` says whether a row should carry the "Not synced yet" mark. When something syncs, the
 * page's data is fetched again, so the server's answer (including an adjusted one) replaces the overlay.
 */
export function useWithPending<T extends object>(
  rows: readonly T[],
  opts: { collection: string; key: (row: T) => string; refreshOnSync?: boolean },
) {
  const { state } = useOffline();
  const items = state.items ?? EMPTY;
  const router = useRouter();

  // Changes seen waiting while these rows were on show. When one syncs it stays laid on (without the mark)
  // until fresh rows arrive, so the screen doesn't flick back to the old value in between.
  const [track, setTrack] = useState<Track<T>>(() => ({ rows, items, seen: liveRefs(items) }));
  if (track.rows !== rows) {
    setTrack({ rows, items, seen: liveRefs(items) });
  } else if (track.items !== items) {
    const seen = new Set(track.seen);
    for (const ref of liveRefs(items)) seen.add(ref);
    setTrack({ rows, items, seen });
  }

  const { collection, key } = opts;
  const result = useMemo(
    () => applyOverlay(rows, { collection, keyOf: key, items, keepSynced: track.seen }),
    [rows, collection, key, items, track.seen],
  );

  // Fetch fresh rows once something this screen shows has synced.
  const syncedCount = useMemo(
    () => items.filter((i) => i.state === "synced" && track.seen.has(i.clientRef)).length,
    [items, track.seen],
  );
  const lastCount = useRef(syncedCount);
  const refreshOnSync = opts.refreshOnSync !== false;
  useEffect(() => {
    if (syncedCount > lastCount.current && refreshOnSync && state.online) {
      const t = window.setTimeout(() => {
        // Unlocking refreshes the page anyway.
        if (!screenLocked()) router.refresh();
      }, 400);
      lastCount.current = syncedCount;
      return () => window.clearTimeout(t);
    }
    lastCount.current = syncedCount;
  }, [syncedCount, refreshOnSync, router, state.online]);

  const pendingKeys = result.pendingKeys;
  return { rows: result.rows, isPending: (k: string) => pendingKeys.has(k), pendingKeys };
}
