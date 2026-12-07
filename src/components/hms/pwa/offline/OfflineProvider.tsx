"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { createOfflineManager, type OfflineManager } from "@/lib/hms/pwa/offline/offline-manager";
import { emptyOfflineState, OfflineContext, type OfflineCtx } from "@/components/hms/pwa/offline/offline-context";
import { SyncQueuePanel } from "@/components/hms/pwa/offline/SyncQueuePanel";
import { UpdatePrompt } from "@/components/hms/pwa/offline/UpdatePrompt";
import { AppAlertsSetup } from "@/components/hms/pwa/AppAlertsSetup";
import { toast } from "@/hooks/use-toast";

/** Shown when a button tries to save while offline. Temporary until saving offline arrives (OF-3). */
export const SAVING_OFFLINE_SOON = "You're offline. Saving offline is coming soon: nothing was saved, so please try again once you're back online.";

/**
 * Mounts offline mode for one signed-in person at one hotel: the local store, the outbox, the service
 * worker and the update prompt. Everything below it can read the state with useOffline().
 */
export function OfflineProvider({
  slug,
  userId,
  app,
  showTools,
  screens = [],
  children,
}: {
  slug: string;
  userId: string;
  /** The department app this person works in (e.g. "housekeeping"). */
  app: string;
  /** Show the harmless test-note tool in the Sync queue (owners and admins). */
  showTools: boolean;
  /** The screens this login keeps offline (its sidebar and app shortcuts); saved every 10 minutes while online. */
  screens?: readonly string[];
  children: React.ReactNode;
}) {
  // Created for this person and hotel; it touches the browser only once started in the effect below.
  // Keyed on the list's text: a refreshed layout sends an equal list as a new array, which must not restart offline mode.
  const screensKey = screens.join("|");
  const manager = useMemo<OfflineManager>(
    () => createOfflineManager({ slug, userId, app, screens: screensKey ? screensKey.split("|") : [] }),
    [slug, userId, app, screensKey],
  );
  const [queueOpen, setQueueOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    void manager.start();
    return () => manager.destroy();
  }, [manager]);

  // Every screen reached inside the app is saved for offline use (the worker only sees full page loads).
  useEffect(() => {
    if (pathname) manager.noteScreen(pathname + window.location.search);
  }, [manager, pathname]);

  // Until saving offline arrives (OF-3), a change made while offline is stopped with a plain message rather
  // than failing somewhere inside the screen. Reading and the existing offline queues are untouched.
  useEffect(() => {
    const original = window.fetch;
    let lastToast = 0;
    const tell = () => {
      if (Date.now() - lastToast < 4000) return;
      lastToast = Date.now();
      toast({ title: "Not saved", description: SAVING_OFFLINE_SOON, variant: "destructive" });
    };
    const guarded: typeof window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : null;
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      let url: URL | null = null;
      try {
        url = new URL(request ? request.url : String(input), window.location.href);
      } catch {
        url = null;
      }
      const isWrite = method !== "GET" && method !== "HEAD" && url?.origin === window.location.origin && !url.pathname.startsWith("/auth/");
      // Actions that carry a clientRef already save themselves on the device when offline (the Phase 3 queues).
      const queuesItself = typeof init?.body === "string" && init.body.includes('"clientRef"');
      if (!isWrite) return original(input, init);
      if (queuesItself) {
        const res = await original(input, init);
        if (res.ok) manager.noteChange();
        return res;
      }
      if (!manager.getState().online) {
        console.info(`[offline] ${method} ${url?.pathname} held back: saving offline is coming (OF-3).`);
        tell();
        return new Response(JSON.stringify({ error: SAVING_OFFLINE_SOON, offline: true }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      try {
        const res = await original(input, init);
        // Saved on the server: the saved copy of this screen (and soon the others) is refreshed.
        if (res.ok) manager.noteChange();
        return res;
      } catch (error) {
        // The connection dropped on the way: find out, and say so if it is gone.
        await manager.checkNow();
        if (!manager.getState().online) tell();
        throw error;
      }
    };
    window.fetch = guarded;
    return () => {
      if (window.fetch === guarded) window.fetch = original;
    };
  }, [manager]);

  const state = useSyncExternalStore(
    (cb) => manager.subscribe(cb),
    () => manager.getState(),
    () => emptyOfflineState,
  );

  // Once per device: the browser may clear saved screens, so say how to keep offline work safe.
  useEffect(() => {
    if (!state.storageTip) return;
    toast({ title: "Keep offline work safe", description: state.storageTip });
    manager.dismissStorageTip();
  }, [manager, state.storageTip]);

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
