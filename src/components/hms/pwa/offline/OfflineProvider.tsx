"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { createOfflineManager, type OfflineManager } from "@/lib/hms/pwa/offline/offline-manager";
import { emptyOfflineState, OfflineContext, type OfflineCtx } from "@/components/hms/pwa/offline/offline-context";
import { SyncQueuePanel } from "@/components/hms/pwa/offline/SyncQueuePanel";
import { UpdatePrompt } from "@/components/hms/pwa/offline/UpdatePrompt";
import { AppAlertsSetup } from "@/components/hms/pwa/AppAlertsSetup";
import { lastSuccessToast, toast } from "@/hooks/use-toast";
import { MUTATE_SLOW_MS } from "@/lib/hms/pwa/offline/mutate";

/** Shown when a button tries to save while offline. Temporary until saving offline arrives (OF-3). */
export const SAVING_OFFLINE_SOON = "You're offline, and this can't be saved offline: nothing was saved. Try again once you're back online.";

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
    // Owners and admins (the same people who get the sync tools) may sign out with changes not sent yet (OF-11).
    () => createOfflineManager({ slug, userId, app, screens: screensKey ? screensKey.split("|") : [], canForceSignOut: showTools }),
    [slug, userId, app, screensKey, showTools],
  );
  const [queueOpen, setQueueOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    void manager.start();
    return () => manager.destroy();
  }, [manager]);

  // "It saved" must not vanish because the page reloaded a moment later: it is shown again on the page that opens.
  useEffect(() => {
    const key = `hms-saved-message:${slug}:${userId}`;
    try {
      const kept = JSON.parse(sessionStorage.getItem(key) || "null") as { title: string; description?: string; at: number } | null;
      sessionStorage.removeItem(key);
      // After this effect, so the toaster is listening.
      if (kept && Date.now() - kept.at < 60_000) window.setTimeout(() => toast({ title: kept.title, description: kept.description, variant: "success" }), 0);
    } catch {
      /* private mode */
    }
    const keep = () => {
      const last = lastSuccessToast();
      if (!last || Date.now() - last.at > 6000) return;
      try {
        sessionStorage.setItem(key, JSON.stringify(last));
      } catch {
        /* private mode */
      }
    };
    window.addEventListener("pagehide", keep);
    return () => window.removeEventListener("pagehide", keep);
  }, [slug, userId]);

  // Every screen reached inside the app is saved for offline use (the worker only sees full page loads).
  useEffect(() => {
    if (pathname) manager.noteScreen(pathname + window.location.search);
  }, [manager, pathname]);

  // A change on a screen that can't save offline is stopped with a plain message rather than failing somewhere inside
  // the screen. Reading, and actions that save themselves on the device, are untouched.
  useEffect(() => {
    const original = window.fetch;
    let lastToast = 0;
    // Something the person just did, not a write a screen makes by itself (on load, on a timer): those are handled
    // quietly, or opening a screen offline would greet them with "Not saved" (OF-11).
    const byPersonNow = () => {
      const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
      return activation ? activation.isActive : true;
    };
    const tell = (title: string, description: string) => {
      if (Date.now() - lastToast < 4000) return;
      lastToast = Date.now();
      toast({ title, description, variant: "destructive" });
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
      const byPerson = byPersonNow();
      if (queuesItself) {
        const done = manager.beginWrite(byPerson);
        let ok = false;
        try {
          const res = await original(input, init);
          ok = res.ok;
          if (ok) manager.noteChange();
          return res;
        } finally {
          done(ok);
        }
      }
      if (!manager.getState().online) {
        console.info(`[offline] ${method} ${url?.pathname} held back: this screen can't save offline.`);
        if (byPerson) tell("Not saved", SAVING_OFFLINE_SOON);
        return new Response(JSON.stringify({ error: SAVING_OFFLINE_SOON, offline: true }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      const done = manager.beginWrite(byPerson);
      let ok = false;
      // A slow answer is said to be slow, or the person tries again and enters it twice. It stays up until the
      // save ends: these saves have no time limit of their own.
      let stopNotice: (() => void) | null = null;
      const slow = byPerson
        ? window.setTimeout(() => {
            stopNotice = toast({ title: "Still saving…", description: "The server is slow to answer. Please wait, and don't enter it again.", duration: Infinity }).dismiss;
          }, MUTATE_SLOW_MS)
        : undefined;
      try {
        const res = await original(input, init);
        ok = res.ok;
        // Saved on the server: the saved copy of this screen (and soon the others) is refreshed.
        if (ok) manager.noteChange();
        return res;
      } catch (error) {
        // The connection dropped on the way (not a request the screen itself called off). The server may have saved
        // it before the answer was lost, so nobody is told it failed.
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          if (byPerson) tell("We don't know if that was saved", "The connection dropped before the server answered. Reload this screen and check before you enter it again.");
          void manager.checkNow();
        }
        throw error;
      } finally {
        window.clearTimeout(slow);
        (stopNotice as (() => void) | null)?.();
        done(ok);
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
