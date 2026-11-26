"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createOfflineManager, type OfflineManager } from "@/lib/hms/pwa/offline/offline-manager";
import { emptyOfflineState, OfflineContext, type OfflineCtx } from "@/components/hms/pwa/offline/offline-context";
import { SyncQueuePanel } from "@/components/hms/pwa/offline/SyncQueuePanel";
import { UpdatePrompt } from "@/components/hms/pwa/offline/UpdatePrompt";
import { AppAlertsSetup } from "@/components/hms/pwa/AppAlertsSetup";

/**
 * Mounts offline mode for one signed-in person at one hotel: the local store, the outbox, the service
 * worker and the update prompt. Everything below it can read the state with useOffline().
 */
export function OfflineProvider({
  slug,
  userId,
  app,
  showTools,
  children,
}: {
  slug: string;
  userId: string;
  /** The department app this person works in (e.g. "housekeeping"). */
  app: string;
  /** Show the harmless test-note tool in the Sync queue (owners and admins). */
  showTools: boolean;
  children: React.ReactNode;
}) {
  // Created for this person and hotel; it touches the browser only once started in the effect below.
  const manager = useMemo<OfflineManager>(() => createOfflineManager({ slug, userId, app }), [slug, userId, app]);
  const [queueOpen, setQueueOpen] = useState(false);

  useEffect(() => {
    void manager.start();
    return () => manager.destroy();
  }, [manager]);

  const state = useSyncExternalStore(
    (cb) => manager.subscribe(cb),
    () => manager.getState(),
    () => emptyOfflineState,
  );

  const value = useMemo<OfflineCtx>(() => ({ manager, state, openQueue: () => setQueueOpen(true) }), [manager, state]);

  return (
    <OfflineContext.Provider value={value}>
      {children}
      <UpdatePrompt />
      <AppAlertsSetup slug={slug} userId={userId} app={app} />
      <SyncQueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} showTools={showTools} />
    </OfflineContext.Provider>
  );
}
