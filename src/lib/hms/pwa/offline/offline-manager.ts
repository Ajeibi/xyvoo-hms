import { beaconPlatform, deviceLabel, getDeviceId, isStandaloneApp } from "@/lib/hms/pwa/device-info";
import { HMS_APP_VERSION } from "@/lib/hms/pwa/offline/constants";
import { announceSession, askPageSource, pageAsOf, saveScreens, wipeSavedPages } from "@/lib/hms/pwa/offline/page-cache";
import { openLocalStore, retireOtherUsersStore, type LocalStore, type SnapshotSummary } from "@/lib/hms/pwa/offline/idb-store";
import { clockIsOff, countItems, type Counts, type OutboxItem, type SendResult } from "@/lib/hms/pwa/offline/outbox-core";
import { createSyncEngine, type SyncEngine } from "@/lib/hms/pwa/offline/sync-engine";
import { disableDevicePush } from "@/lib/hms/pwa/push-client";

/*
 * Browser side of offline mode, one per signed-in user and hotel on this page:
 * opens the local store, runs the outbox engine, watches the connection, registers the HMS service
 * worker, checks /api/hms/app/status (minimum version, signed in, suspended) and tells React what changed.
 */

export const SW_URL = "/hms-alerts-sw.js";
export const SW_SCOPE = "/hms/";

export type OfflineState = {
  ready: boolean;
  /** The server can be reached. False when the device is offline, the internet behind the Wi-Fi is down, or this page came from a saved copy and nothing has answered since. */
  online: boolean;
  /** When the page on screen was made on the server (ms): the "data as of" time. */
  asOf: number | null;
  /** The page on screen is a saved copy (offline, or the network was too slow). */
  fromCopy: boolean;
  syncing: boolean;
  counts: Counts;
  items: OutboxItem[];
  lastSyncAt: number | null;
  lastMessage: string | null;
  /** Server minus device clock (ms), null if never reached. */
  offsetMs: number | null;
  clockOff: boolean;
  /** A newer worker is waiting. */
  updateReady: boolean;
  /** This build is older than the minimum the server accepts. */
  updateRequired: boolean;
  /** Why the update can't be applied right now, or null. */
  updateBlocked: string | null;
  /** The store was emptied because the login was suspended or signed out. */
  wiped: boolean;
};

const initial: OfflineState = {
  ready: false,
  online: true,
  asOf: null,
  fromCopy: false,
  syncing: false,
  counts: { pending: 0, sending: 0, review: 0, failed: 0, total: 0 },
  items: [],
  lastSyncAt: null,
  lastMessage: null,
  offsetMs: null,
  clockOff: false,
  updateReady: false,
  updateRequired: false,
  updateBlocked: null,
  wiped: false,
};

export type OfflineManager = ReturnType<typeof createOfflineManager>;

export function createOfflineManager(cfg: { slug: string; userId: string; app: string }) {
  let state: OfflineState = { ...initial, online: typeof navigator === "undefined" ? true : navigator.onLine };
  const listeners = new Set<() => void>();
  let store: LocalStore | null = null;
  let engine: SyncEngine | null = null;
  let registration: ServiceWorkerRegistration | null = null;
  let applying = false;
  let formDirty = false;
  const cleanups: (() => void)[] = [];
  let runId = 0;

  // Only tell React when something really changed. A re-render on every keystroke put controlled text boxes back to
  // their old value before their onChange ran, so typed text vanished on any screen using useOffline.
  const set = (patch: Partial<OfflineState>) => {
    const changed = (Object.keys(patch) as (keyof OfflineState)[]).some((k) => !Object.is(state[k], patch[k]));
    if (!changed) return;
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  async function refresh() {
    if (!engine) return;
    const items = await engine.list();
    set({ items, counts: countItems(items) });
  }

  async function send(item: OutboxItem, body: unknown): Promise<SendResult> {
    try {
      const res = await fetch(item.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
        cache: "no-store",
      });
      let json: SendResult["body"] = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      return { networkError: false, status: res.status, body: json };
    } catch {
      return { networkError: true };
    }
  }

  /** Throws away everything on this device for this user and hotel. */
  async function wipe(reason?: string) {
    if (store) {
      await store.wipe();
      store = null;
    }
    engine = null;
    // The saved copies of this hotel's pages go too (Layer 1).
    await wipeSavedPages(cfg.slug);
    set({ ...initial, ready: true, online: state.online, asOf: state.asOf, fromCopy: state.fromCopy, wiped: true, lastMessage: reason ?? null });
  }

  let lastBeat = 0;
  /** Installed apps only, at most every 10 minutes: tells the server this device has the app (the Devices list). */
  function deviceQuery() {
    try {
      if (!isStandaloneApp() || Date.now() - lastBeat < 10 * 60_000) return "";
      const id = getDeviceId();
      if (!id) return "";
      lastBeat = Date.now();
      const app = sessionStorage.getItem("xyvoo-hms-app") || cfg.app;
      return `&d=${id}&app=${encodeURIComponent(app)}&p=${beaconPlatform()}&l=${encodeURIComponent(deviceLabel())}`;
    } catch {
      return "";
    }
  }

  /** Asks the server: minimum version, still signed in, not suspended, and its clock. */
  async function checkStatus() {
    if (!navigator.onLine) {
      set({ online: false });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const started = Date.now();
      let res: Response;
      try {
        res = await fetch(`/api/hms/app/status?slug=${encodeURIComponent(cfg.slug)}${deviceQuery()}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal });
      } catch (error) {
        // The request failed outright: the Wi-Fi may be up, but the server can't be reached. A slow answer we gave
        // up on says nothing either way (the page may simply be busy loading), so it leaves the state as it was.
        if (!(error instanceof DOMException && error.name === "AbortError")) set({ online: false });
        return;
      }
      // Any answer means the server is reachable.
      set({ online: true });
      if (!res.ok) return;
      const json = (await res.json()) as { minVersion: number; serverTime: number; session: "ok" | "suspended" | "none" };
      const finished = Date.now();
      // Server time was taken about halfway through the round trip.
      const offsetMs = json.serverTime - Math.round((started + finished) / 2);
      if (json.session === "suspended" || json.session === "none") {
        void disableDevicePush(cfg.slug);
        await wipe(json.session === "suspended" ? "This login is suspended, so saved data was removed from this device." : "You are signed out, so saved data was removed from this device.");
        return;
      }
      await store?.meta.set("offsetMs", offsetMs);
      await store?.meta.set("lastContactAt", finished);
      await store?.meta.set("appVersion", HMS_APP_VERSION);
      set({ offsetMs, clockOff: clockIsOff(offsetMs), updateRequired: HMS_APP_VERSION < json.minVersion });
      if (HMS_APP_VERSION < json.minVersion) void registration?.update().catch(() => undefined);
    } catch {
      /* an unreadable answer: nothing to learn */
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function flush(force = false) {
    if (!engine || !navigator.onLine) return;
    set({ syncing: true });
    try {
      // Learn about suspension and the clock before sending anything.
      await checkStatus();
      if (!engine) return;
      const summary = await engine.flush(force);
      const at = Date.now();
      await store?.meta.set("lastSyncAt", at);
      const sent = summary.sent + summary.duplicates;
      set({
        lastSyncAt: at,
        lastMessage: sent ? `Sent ${sent} saved ${sent === 1 ? "action" : "actions"}.` : state.lastMessage,
      });
    } finally {
      set({ syncing: false });
      await refresh();
    }
  }

  function updateBlockedReason(): string | null {
    if (state.counts.total > 0) return "Send your saved actions first. They are safe on this device.";
    if (formDirty) return "Finish what you are typing first.";
    return null;
  }

  function evaluateUpdate() {
    // Only tell subscribers when the reason changes: this runs on every keystroke, and a needless
    // re-render there resets controlled inputs before React sees the typed character.
    const updateBlocked = state.updateReady || state.updateRequired ? updateBlockedReason() : null;
    if (updateBlocked !== state.updateBlocked) set({ updateBlocked });
    // Idle with nothing waiting: apply quietly.
    if (state.updateReady && !state.updateBlocked && document.visibilityState === "hidden") applyUpdate();
  }

  function applyUpdate() {
    if (applying) return;
    // A forced update is never held back by the form check: saved actions stay in IndexedDB and migrate.
    if (!state.updateRequired && updateBlockedReason()) return;
    applying = true;
    const waiting = registration?.waiting;
    if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
    // No new worker waiting (forced update, or a page that is simply old): reload to fetch the new page code.
    else window.location.reload();
  }

  async function registerWorker() {
    if (!("serviceWorker" in navigator)) return;
    try {
      registration = await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE, updateViaCache: "none" });
    } catch {
      return;
    }
    const watch = (reg: ServiceWorkerRegistration) => {
      const mark = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          set({ updateReady: true });
          evaluateUpdate();
        }
      };
      mark();
      reg.addEventListener("updatefound", () => {
        const incoming = reg.installing;
        incoming?.addEventListener("statechange", () => {
          if (incoming.state === "installed") mark();
        });
      });
    };
    watch(registration);
    const onControllerChange = () => {
      if (applying) window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    cleanups.push(() => navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange));
    const onMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === "FLUSH_OUTBOX") void flush();
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    cleanups.push(() => navigator.serviceWorker.removeEventListener("message", onMessage));
    // Whose pages the worker saves for this hotel; another person's saved pages go now (shared devices).
    await announceSession(cfg.slug, cfg.userId);
    void registration.update().catch(() => undefined);
  }

  async function requestBackgroundSync() {
    try {
      const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
      await reg.sync?.register("hms-outbox");
    } catch {
      /* Not supported (iOS, Firefox): foreground triggers cover it. */
    }
  }

  async function start() {
    const id = ++runId;
    set({ asOf: pageAsOf() });
    // A page the worker answered from a saved copy starts as offline until the server answers. Asked first,
    // so the offline strip shows at once rather than after the local store opens.
    const source = askPageSource();
    void source.then((s) => {
      if (id !== runId) return;
      if (s?.fromCopy) set({ fromCopy: true, online: false, asOf: s.asOf ?? state.asOf });
      else rememberSaved(location.pathname + location.search);
    });
    let opened: LocalStore;
    try {
      await retireOtherUsersStore(cfg.slug, cfg.userId);
      opened = await openLocalStore(cfg.slug, cfg.userId, cfg.app);
    } catch {
      // No IndexedDB (private mode, blocked): the app still works online, nothing is queued.
      set({ ready: true, lastMessage: "Offline saving isn't available in this browser window." });
      return;
    }
    // Stopped (or restarted) while opening: let this copy go.
    if (id !== runId) {
      opened.close();
      return;
    }
    store = opened;
    const offsetSaved = await opened.meta.get<number>("offsetMs");
    const lastSyncAt = await opened.meta.get<number>("lastSyncAt");
    await opened.snapshots.purgeExpired();
    if (id !== runId) return;
    engine = createSyncEngine({
      storage: store.outbox,
      userId: cfg.userId,
      send,
      getOffsetMs: () => state.offsetMs,
      onChange: () => void refresh(),
    });
    set({ ready: true, offsetMs: offsetSaved, clockOff: clockIsOff(offsetSaved), lastSyncAt });
    await refresh();

    // The device says it is back: the status check decides whether the server really answers.
    const onOnline = () => void flush();
    const onOffline = () => set({ online: false });
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        if (!navigator.onLine) set({ online: false });
        void flush();
      } else evaluateUpdate();
    };
    const onInput = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !(t as HTMLInputElement).closest("[data-offline-ignore]")) {
        formDirty = true;
        // After the keystroke is handled: a state change inside the input event would re-render before React's onChange.
        window.setTimeout(evaluateUpdate, 0);
      }
    };
    const onSubmit = () => {
      formDirty = false;
      evaluateUpdate();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("input", onInput, true);
    document.addEventListener("submit", onSubmit, true);
    cleanups.push(() => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("submit", onSubmit, true);
    });
    // Retry timer while the app is open: sends anything whose delay is up, checks the update rules.
    const timer = window.setInterval(() => {
      if (navigator.onLine && state.counts.pending > 0) void flush();
      // While the server can't be reached, keep asking, so the strip goes as soon as it answers.
      else if (navigator.onLine && !state.online) void checkStatus();
      evaluateUpdate();
    }, 15_000);
    cleanups.push(() => window.clearInterval(timer));
    // Sign-out: warn about unsent actions, then empty the store before the form goes.
    const onLogout = (e: Event) => {
      const form = e.target as HTMLFormElement;
      if (!form?.action || !/\/auth\/logout(\?|$)/.test(form.action) || form.dataset.offlineChecked === "1") return;
      e.preventDefault();
      const unsent = state.counts.pending + state.counts.sending + state.counts.review + state.counts.failed;
      const go = unsent === 0 || window.confirm(`You have ${unsent} saved ${unsent === 1 ? "action" : "actions"} not sent yet. If you sign out now they will be deleted from this device. Sign out anyway?`);
      if (!go) return;
      // This device stops getting the signed-out person's alerts (they are still signed in for the request).
      void Promise.all([disableDevicePush(cfg.slug), wipe()]).finally(() => {
        form.dataset.offlineChecked = "1";
        if (form.requestSubmit) form.requestSubmit();
        else form.submit();
      });
    };
    document.addEventListener("submit", onLogout, true);
    cleanups.push(() => document.removeEventListener("submit", onLogout, true));

    await registerWorker();
    await source;
    if (id !== runId) return;
    void requestBackgroundSync();
    await checkStatus();
    if (navigator.onLine) void flush();
  }

  // Screens reached by a link inside the app come as RSC data, which the worker never saves, so the page
  // asks it to save each new screen in the background. A screen saved in the last few minutes is skipped.
  const savedAt = new Map<string, number>();
  const SAVE_EVERY_MS = 5 * 60_000;
  function rememberSaved(path: string) {
    savedAt.set(path, Date.now());
  }
  function noteScreen(path: string) {
    if (!state.online || !path.startsWith(`/hms/${cfg.slug}/`)) return;
    const last = savedAt.get(path);
    if (last && Date.now() - last < SAVE_EVERY_MS) return;
    rememberSaved(path);
    void saveScreens(cfg.slug, [path]);
  }

  return {
    start,
    destroy() {
      runId++;
      cleanups.splice(0).forEach((c) => c());
      store?.close();
      store = null;
      engine = null;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    getServerState: () => initial,
    flushNow: () => flush(true),
    /** A new screen is on show (client-side navigation): save it for offline use. */
    noteScreen,
    /** Asks the server now whether it can be reached. */
    checkNow: checkStatus,
    async enqueue(input: Omit<Parameters<SyncEngine["enqueue"]>[0], "userId" | "slug" | "dept">) {
      if (!engine) throw new Error("Offline saving isn't available in this browser window.");
      const item = await engine.enqueue({ ...input, userId: cfg.userId, slug: cfg.slug, dept: cfg.app });
      await refresh();
      void requestBackgroundSync();
      if (navigator.onLine) void flush();
      return item;
    },
    retry: async (ref: string) => {
      await engine?.retry(ref);
      await refresh();
      void flush(true);
    },
    discard: async (ref: string) => {
      await engine?.discard(ref);
      await refresh();
    },
    applyUpdate,
    saveSnapshot: async (key: string, data: unknown, summary: SnapshotSummary, ttlMs?: number) => (store ? store.snapshots.put(key, data, summary, ttlMs) : false),
    getSnapshot: async (key: string) => (store ? store.snapshots.get(key) : null),
    wipe,
  };
}

