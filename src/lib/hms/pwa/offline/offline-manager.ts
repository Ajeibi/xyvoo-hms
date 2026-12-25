import { beaconPlatform, deviceLabel, getDeviceId, isStandaloneApp } from "@/lib/hms/pwa/device-info";
import { HMS_APP_VERSION } from "@/lib/hms/pwa/offline/constants";
import { announceSession, askCacheStats, askPageSource, pageAsOf, saveScreens, trimSavedPages, warmScreens, wipeSavedPages, type LivePage } from "@/lib/hms/pwa/offline/page-cache";
import { lowOnSpace, pagesToKeep, pendingQuery, reportQuery, warmDue, warmList, warmPace, type BatteryHint, type NetworkHint, type OfflineReport, type PendingReport } from "@/lib/hms/pwa/offline/warm-up";
import { isQuotaError, OutboxFullError, openLocalStore, retireOtherUsersStore, type LocalStore, type SnapshotSummary } from "@/lib/hms/pwa/offline/idb-store";
import { buildBody, clockIsOff, countItems, serverTimeOf, type Counts, type OutboxItem, type SendResult } from "@/lib/hms/pwa/offline/outbox-core";
import { createSyncEngine, type SyncEngine } from "@/lib/hms/pwa/offline/sync-engine";
import { disableDevicePush } from "@/lib/hms/pwa/push-client";
import { createPinVault, getPinVault, registerPinVault } from "@/lib/hms/pwa/offline/offline-pins";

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
  /** The saved copy is on show because the server was slow. The connection itself is fine, so saving works. */
  slow: boolean;
  /** What became of the live page behind a slow copy. */
  live: LivePage | null;
  /** This person saved something after the copy on screen was made (server time, ms), so it may be missing from it. */
  changedSince: number | null;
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
  /** When every screen of this app was last saved for offline use (warm-up), or null. */
  warmedAt: number | null;
  /** A one-time tip about keeping offline work safe (the browser may clear this site's storage). */
  storageTip: string | null;
};

const TAKEOVER_RELOAD_KEY = "hms-sw-reloaded-at";
const LIVE_RELOAD_KEY = "hms-live-reloaded";
/** After a save, the page stays put this long so its message can be read. */
const SAVED_MESSAGE_MS = 6000;

const initial: OfflineState = {
  ready: false,
  online: true,
  asOf: null,
  fromCopy: false,
  slow: false,
  live: null,
  changedSince: null,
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
  warmedAt: null,
  storageTip: null,
};

export type OfflineManager = ReturnType<typeof createOfflineManager>;

export function createOfflineManager(cfg: {
  slug: string;
  userId: string;
  app: string;
  /** The screens this login keeps offline (its sidebar and app shortcuts), saved every 10 minutes while online. */
  screens?: readonly string[];
  /** Owners and admins may sign out with changes not sent yet; they go to Needs attention first (OF-11). */
  canForceSignOut?: boolean;
}) {
  let state: OfflineState = { ...initial, online: typeof navigator === "undefined" ? true : navigator.onLine };
  const listeners = new Set<() => void>();
  let store: LocalStore | null = null;
  let engine: SyncEngine | null = null;
  let registration: ServiceWorkerRegistration | null = null;
  let applying = false;
  let formDirty = false;
  // Writes on their way to the server: reloading now would lose their answer.
  let writesOnTheWay = 0;
  let lastSavedAt = 0;
  // The copy this page was opened from, if any (its address and what the worker said about it).
  let openedFrom: { path: string; asOf: number | null; slow: boolean } | null = null;
  // A new service worker took over this page (it activates at once). The page reloads once, when safe, to run with it.
  let takenOver = false;
  const cleanups: (() => void)[] = [];
  let runId = 0;
  // Offline PINs (OF-8): kept in this login's store, so a wipe takes them too.
  const pins = createPinVault({ slug: cfg.slug, deviceId: getDeviceId, meta: () => store?.meta ?? null });
  registerPinVault(cfg.slug, pins);
  let pinsAt = 0;
  const PINS_EVERY_MS = 10 * 60_000;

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
        method: item.method ?? "POST",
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
    pins.forget();
    pinsAt = 0;
    // The saved copies of this hotel's pages go too (Layer 1).
    await wipeSavedPages(cfg.slug);
    set({ ...initial, ready: true, online: state.online, asOf: state.asOf, fromCopy: state.fromCopy, wiped: true, lastMessage: reason ?? null });
  }

  /**
   * Signed out (the login ran out) with changes not sent yet: they must not be lost. Sending stops (there is no
   * login to send them with), the saved screens and data copy go, and the outbox stays in this person's own store,
   * so the changes go as soon as they sign in again on this device.
   */
  async function signedOutKeepingUnsent(count: number) {
    engine = null;
    pins.forget();
    pinsAt = 0;
    void disableDevicePush(cfg.slug);
    await store?.snapshots.clear().catch(() => undefined);
    await wipeSavedPages(cfg.slug);
    set({
      lastMessage: `You are signed out. ${count} change${count === 1 ? "" : "s"} not sent yet ${count === 1 ? "is" : "are"} kept on this device and will be sent when you sign in again.`,
    });
  }

  let lastBeat = 0;
  /**
   * The pending count the server last heard from this device for this hotel; -1 before the first report. Kept in
   * localStorage, not memory: every tab of the hotel shares one outbox, so whichever tab sends the changes must also
   * know what the server was told, and a reload must not forget it.
   */
  const pendingKey = `xyvoo-pending-reported:${cfg.slug}`;
  let pendingMemory = -1;
  function reportedPending(): number {
    try {
      const raw = localStorage.getItem(pendingKey);
      if (raw == null) return pendingMemory;
      const v = Number(raw);
      return Number.isFinite(v) ? v : pendingMemory;
    } catch {
      return pendingMemory;
    }
  }
  function setReportedPending(count: number) {
    pendingMemory = count;
    try {
      localStorage.setItem(pendingKey, String(count));
    } catch {
      /* private mode: the count is only kept for this page */
    }
  }

  /** Changes on this device that haven't reached the server, and when the oldest was made (server time). */
  function pendingNow(): PendingReport {
    const waiting = state.items.filter((i) => i.state !== "synced");
    const oldest = waiting.reduce<number | null>((min, i) => {
      const at = serverTimeOf(i);
      return min == null || at < min ? at : min;
    }, null);
    return { count: waiting.length, oldestAt: oldest };
  }

  /** The count the current status request carries; it counts as told only once the server answers. */
  let sendingPending: number | null = null;

  /**
   * Installed apps, at most every 10 minutes: tells the server this device has the app (the Devices list), with how
   * much of the hotel it holds offline, how old that is, and whether the browser keeps its storage. Any device
   * (browser tab too) also reports at once when the number of changes it holds unsynced changes, so the night audit
   * knows which devices still hold part of the day (OF-10). A page that never reported says its count once, even zero,
   * so a count left on the server by an older page or another tab is cleared.
   */
  async function deviceQuery() {
    sendingPending = null;
    try {
      const pending = pendingNow();
      // A device holding changes keeps saying so every 10 minutes, browser tab too, so the server can tell when
      // it has been online for hours without sending them (a stuck device, OF-11).
      const beat = (isStandaloneApp() || pending.count > 0) && Date.now() - lastBeat >= 10 * 60_000;
      const told = reportedPending();
      const pendingChanged = pending.count !== told && (pending.count > 0 || told !== 0 || isStandaloneApp());
      const id = getDeviceId();
      if (!id) return "";
      // Every status call names the device, so a manager's "Sign out" or "Remove" reaches it (OF-11).
      if (!beat && !pendingChanged) return `&dv=${id}`;
      if (beat) lastBeat = Date.now();
      sendingPending = pending.count;
      const app = sessionStorage.getItem("xyvoo-hms-app") || cfg.app;
      const report = beat ? await offlineReport() : null;
      return `&d=${id}&app=${encodeURIComponent(app)}&p=${beaconPlatform()}&l=${encodeURIComponent(deviceLabel())}${report ? reportQuery(report) : ""}${pendingQuery(pending)}`;
    } catch {
      return "";
    }
  }

  /** The saved copy (pages, size, oldest) and the device's storage. Trims old saved pages when space is short. */
  async function offlineReport(): Promise<OfflineReport | null> {
    const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
    const [stats, estimate, persisted] = await Promise.all([
      askCacheStats(cfg.slug),
      storage?.estimate ? storage.estimate().catch(() => null) : Promise.resolve(null),
      storage?.persisted ? storage.persisted().catch(() => null) : Promise.resolve(null),
    ]);
    if (!stats) return null;
    const usage = estimate?.usage ?? null;
    const quota = estimate?.quota ?? null;
    if (lowOnSpace(usage, quota) && stats.pages > 20) void trimSavedPages(cfg.slug, pagesToKeep(stats.pages));
    return { pages: stats.pages, pageBytes: stats.pageBytes, oldestAsOf: stats.oldestAsOf, usage, quota, persisted };
  }

  /** Changes on this device the server has not taken: waiting, being sent, or refused. Ones in review are already in Needs attention. */
  function unsentItems() {
    return state.items.filter((i) => i.state === "pending" || i.state === "sending" || i.state === "failed");
  }

  /**
   * Moves the changes not sent yet to the Needs attention inbox on the server, before this device signs out.
   * "forced": an owner or admin signing out themselves; "requested": a manager signed this device out.
   * The server takes the request only from such a login, or from a device it asked to sign out.
   */
  async function exportUnsent(why: "forced" | "requested"): Promise<boolean> {
    try {
      const items = unsentItems().map((item) => {
        const payload: Record<string, unknown> = { ...buildBody(item) };
        delete payload.slug;
        delete payload.clientRef;
        return { clientRef: item.clientRef, kind: item.kind, dept: item.dept, label: item.label, endpoint: item.endpoint, method: item.method ?? "POST", offlineAt: new Date(serverTimeOf(item)).toISOString(), payload };
      });
      const res = await fetch("/api/hms/app/signout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ slug: cfg.slug, deviceId: getDeviceId(), why, items }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** A manager signed this device out, or took it off the Devices list (OF-11). */
  let signingOut = false;
  async function signOutRequested(removed: boolean) {
    if (signingOut) return;
    signingOut = true;
    try {
      await refresh();
      // Nothing is lost: changes not sent go to Needs attention first. If that fails, try again on the next check.
      if (!(await exportUnsent("requested"))) return;
      await disableDevicePush(cfg.slug);
      await wipe(removed ? "This device was removed from the hotel's Devices list, so it was signed out." : "A manager signed this device out.");
      const form = document.createElement("form");
      form.method = "POST";
      form.action = "/auth/logout";
      form.dataset.offlineChecked = "1";
      form.style.display = "none";
      document.body.appendChild(form);
      form.submit();
    } finally {
      signingOut = false;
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
        res = await fetch(`/api/hms/app/status?slug=${encodeURIComponent(cfg.slug)}${await deviceQuery()}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal });
      } catch (error) {
        // The request failed outright: the Wi-Fi may be up, but the server can't be reached. A slow answer we gave
        // up on says nothing either way (the page may simply be busy loading), so it leaves the state as it was.
        if (!(error instanceof DOMException && error.name === "AbortError")) set({ online: false });
        return;
      }
      // Any answer means the server is reachable.
      set({ online: true });
      if (!res.ok) return;
      if (sendingPending != null) setReportedPending(sendingPending);
      const json = (await res.json()) as { minVersion: number; serverTime: number; session: "ok" | "suspended" | "none" | "signout"; signoutReason?: string };
      const finished = Date.now();
      // Server time was taken about halfway through the round trip.
      const offsetMs = json.serverTime - Math.round((started + finished) / 2);
      if (json.session === "signout") {
        await signOutRequested(json.signoutReason === "removed");
        return;
      }
      if (json.session === "none" && unsentItems().length > 0) {
        // The login only ran out: the changes not sent yet stay, and go once this person signs in again. The saved
        // screens and data copy still go, as for any sign-out.
        await signedOutKeepingUnsent(unsentItems().length);
        return;
      }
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
      // Signed in and reachable: keep the saved screens fresh.
      void warmUp();
      void refreshPins();
    } catch {
      /* an unreadable answer: nothing to learn */
    } finally {
      window.clearTimeout(timer);
    }
  }

  /**
   * The device's PIN list, every 10 minutes while online, and at once after PINs were used offline (to report
   * wrong tries and lift the lock). Someone who took the keys offline gives them back: the screen locks so they
   * take the keys again, checked by the server this time.
   */
  async function refreshPins() {
    if (!store) return;
    const pending = (await pins.locked()) || Boolean(await pins.actingPerson());
    if (!pending && Date.now() - pinsAt < PINS_EVERY_MS) return;
    pinsAt = Date.now();
    try {
      const { releasedActing } = await pins.refresh();
      if (releasedActing) {
        set({ lastMessage: `The connection is back. ${releasedActing} took the keys while offline; take the keys again to carry on.` });
        window.dispatchEvent(new CustomEvent("hms:offline-acting-released", { detail: { slug: cfg.slug, name: releasedActing } }));
      }
    } catch {
      pinsAt = 0;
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
      if (summary.sent > 0) noteChange();
      set({
        lastSyncAt: at,
        lastMessage: sent ? `Sent ${sent} saved ${sent === 1 ? "action" : "actions"}.` : state.lastMessage,
      });
    } finally {
      set({ syncing: false });
      await refresh();
      // What was sent is no longer on this device: tell the server now, not at the next heartbeat.
      const told = reportedPending();
      if (told >= 0 && pendingNow().count !== told) void checkStatus();
    }
  }

  /** Why reloading now would lose something on this screen, or null. Work in the outbox is safe and doesn't count. */
  function busyReason(): string | null {
    if (writesOnTheWay > 0 || Date.now() - lastSavedAt < SAVED_MESSAGE_MS) return "Wait for the save to finish.";
    if (formDirty) return "Finish what you are typing first.";
    // A screen waiting on something a reload would lose (a payment awaiting accounting) marks the page, and an open
    // form window counts even before anything is typed in it.
    if (document.documentElement.dataset.hmsLockHold || document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return "Finish what is on screen first.";
    return null;
  }

  function updateBlockedReason(): string | null {
    // A new worker that already took over only waits for sending to finish: items needing a person's review stay safe
    // in IndexedDB across a reload, and must not hold this page on the old code indefinitely.
    if (state.syncing || state.counts.pending + state.counts.sending > 0) return "Send your saved actions first. They are safe on this device.";
    if (!takenOver && state.counts.total > 0) return "Send your saved actions first. They are safe on this device.";
    return busyReason();
  }

  /** The live page has arrived behind the copy on screen: show it, once, if nothing on this screen would be lost. */
  function showLivePage() {
    if (!state.fromCopy || state.live !== "ready" || applying || busyReason()) return;
    const path = location.pathname + location.search;
    try {
      const last = JSON.parse(sessionStorage.getItem(LIVE_RELOAD_KEY) || "null") as { path: string; at: number } | null;
      if (last && last.path === path && Date.now() - last.at < 60_000) return;
      sessionStorage.setItem(LIVE_RELOAD_KEY, JSON.stringify({ path, at: Date.now() }));
    } catch {
      return; // can't remember that it was done: leave it to the person's tap
    }
    applying = true;
    window.location.reload();
  }

  const changeKey = `hms-last-change:${cfg.slug}:${cfg.userId}`;
  /** When this person last saved something, if that was after the given copy was made. */
  function changeAfter(asOf: number | null) {
    try {
      const at = Number(localStorage.getItem(changeKey)) || 0;
      return asOf && at > asOf ? at : null;
    } catch {
      return null;
    }
  }

  function evaluateUpdate() {
    showLivePage();
    // Only tell subscribers when the reason changes: this runs on every keystroke, and a needless
    // re-render there resets controlled inputs before React sees the typed character.
    const updateBlocked = state.updateReady || state.updateRequired ? updateBlockedReason() : null;
    if (updateBlocked !== state.updateBlocked) set({ updateBlocked });
    // Idle with nothing waiting: apply quietly. A worker that already took over is applied as soon as it is safe.
    if (state.updateReady && !updateBlocked && (document.visibilityState === "hidden" || (takenOver && !reloadedRecently()))) applyUpdate();
  }

  // Stops a reload loop if workers keep changing: one quiet reload a minute at most, then the prompt waits for a tap.
  function reloadedRecently() {
    try {
      return Date.now() - (Number(sessionStorage.getItem(TAKEOVER_RELOAD_KEY)) || 0) < 60_000;
    } catch {
      return false;
    }
  }

  function applyUpdate() {
    if (applying) return;
    // A forced update is never held back by the form check: saved actions stay in IndexedDB and migrate.
    if (!state.updateRequired && updateBlockedReason()) return;
    applying = true;
    try {
      sessionStorage.setItem(TAKEOVER_RELOAD_KEY, String(Date.now()));
    } catch {
      /* private mode: the reload still happens */
    }
    const waiting = registration?.waiting;
    if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
    // No new worker waiting (forced update, or a page that is simply old): reload to fetch the new page code.
    else window.location.reload();
  }

  function onLivePage(live: LivePage) {
    if (!openedFrom?.slow || location.pathname + location.search !== openedFrom.path) return;
    set({ live });
    if (live === "ready") showLivePage();
    // It never came: find out whether the server can be reached at all.
    else if (live === "failed") void checkStatus();
  }

  async function registerWorker() {
    if (!("serviceWorker" in navigator)) return;
    // Controlled by an older worker when this page loaded: a takeover then means "reload into the new one".
    // The very first install has nothing to replace.
    const hadController = Boolean(navigator.serviceWorker.controller);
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
      if (applying) {
        window.location.reload();
        return;
      }
      if (!hadController) return;
      takenOver = true;
      set({ updateReady: true });
      evaluateUpdate();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    cleanups.push(() => navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange));
    const onMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === "FLUSH_OUTBOX") void flush();
      else if (event.data && event.data.type === "HMS_LIVE_PAGE") onLivePage(event.data.live as LivePage);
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
    // A page the worker answered from a saved copy starts as offline until the server answers, unless the server
    // was only slow: then the connection works, and so does saving. Asked first, so the strip shows at once rather
    // than after the local store opens.
    const path = location.pathname + location.search;
    const source = askPageSource();
    void source.then((s) => {
      if (id !== runId) return;
      if (!s?.fromCopy) {
        rememberSaved(path);
        return;
      }
      const slow = Boolean(s.slow) && navigator.onLine;
      const asOf = s.asOf ?? state.asOf;
      openedFrom = { path, asOf, slow };
      set({ fromCopy: true, slow, asOf, changedSince: changeAfter(asOf), ...(slow ? {} : { online: false }) });
      if (s.live && slow) onLivePage(s.live);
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
      else if (state.online) void warmUp();
      evaluateUpdate();
    }, 15_000);
    cleanups.push(() => window.clearInterval(timer));
    // Sign-out with changes not sent yet is blocked with the count (plan 8). An owner or admin can go anyway while
    // online: the changes are moved to Needs attention first, where a manager can send or discard them (OF-11).
    const onLogout = (e: Event) => {
      const form = e.target as HTMLFormElement;
      if (!form?.action || !/\/auth\/logout(\?|$)/.test(form.action) || form.dataset.offlineChecked === "1") return;
      e.preventDefault();
      const unsent = unsentItems().length;
      const leave = () =>
        void Promise.all([disableDevicePush(cfg.slug), wipe()]).finally(() => {
          // This device stops getting the signed-out person's alerts (they are still signed in for the request).
          form.dataset.offlineChecked = "1";
          if (form.requestSubmit) form.requestSubmit();
          else form.submit();
        });
      if (unsent === 0) return leave();
      // Online, try sending them first: most of the time that settles it.
      if (state.online && !form.dataset.offlineTried) {
        form.dataset.offlineTried = "1";
        void flush().finally(() => {
          if (form.requestSubmit) form.requestSubmit();
          else form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
        });
        return;
      }
      delete form.dataset.offlineTried;
      const what = `${unsent} ${unsent === 1 ? "change" : "changes"} not synced yet`;
      if (!cfg.canForceSignOut) {
        window.alert(`${what}. Connect to the internet so ${unsent === 1 ? "it is" : "they are"} sent, then sign out. A manager can also sign this device out from the Devices list.`);
        return;
      }
      if (!state.online) {
        window.alert(`${what}. Connect to the internet first: signing out moves them to Needs attention, which needs a connection.`);
        return;
      }
      if (!window.confirm(`${what}. Sign out anyway? They will be moved to Needs attention, where a manager can send or discard each one.`)) return;
      void exportUnsent("forced").then((ok) => {
        if (ok) leave();
        else window.alert("The changes couldn't be moved to Needs attention, so you are still signed in. Try again in a moment.");
      });
    };
    document.addEventListener("submit", onLogout, true);
    cleanups.push(() => document.removeEventListener("submit", onLogout, true));

    await registerWorker();
    await source;
    if (id !== runId) return;
    void requestBackgroundSync();
    void keepStorage();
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
    // Moving to another screen inside the app brings live data; coming back to the one opened from a copy shows it again.
    if (openedFrom) {
      const back = path === openedFrom.path;
      if (!back && state.fromCopy) set({ fromCopy: false, slow: false, live: null, changedSince: null, asOf: Date.now() });
      else if (back && !state.fromCopy) set({ fromCopy: true, slow: openedFrom.slow, asOf: openedFrom.asOf, changedSince: changeAfter(openedFrom.asOf) });
    }
    if (!state.online || !path.startsWith(`/hms/${cfg.slug}/`)) return;
    const last = savedAt.get(path);
    if (last && Date.now() - last < SAVE_EVERY_MS) return;
    rememberSaved(path);
    void saveScreens(cfg.slug, [path]);
  }

  // Warm-up (OF-2): every screen of this login's app is saved after sign-in and then every 10 minutes while
  // online, sooner after a change. The time of the last round is kept in the local store, so several open tabs
  // and reloads share one schedule.
  let warming = false;
  let changedAt: number | null = null;
  let changeTimer: number | null = null;

  function networkHint(): NetworkHint {
    return (navigator as Navigator & { connection?: NetworkHint }).connection ?? null;
  }

  async function batteryHint(): Promise<BatteryHint> {
    const get = (navigator as Navigator & { getBattery?: () => Promise<BatteryHint> }).getBattery;
    if (!get) return null;
    try {
      return await get.call(navigator);
    } catch {
      return null;
    }
  }

  async function warmUp() {
    const s = store;
    if (warming || !s || !engine || !state.online || !cfg.screens?.length || !navigator.serviceWorker?.controller) return;
    // Another tab, or an earlier copy of this manager, may still be part-way through a round: it holds a lease.
    const lease = (await s.meta.get<number>("warmLeaseUntil")) ?? 0;
    if (lease > Date.now()) return;
    const last = (await s.meta.get<number>("lastWarmAt")) ?? null;
    if (!warmDue(Date.now(), last, changedAt)) {
      if (last !== state.warmedAt) set({ warmedAt: last });
      return;
    }
    const pace = warmPace(networkHint(), await batteryHint());
    if (!pace.go) return;
    const listed = warmList(cfg.slug, cfg.screens, location.pathname + location.search);
    // Screens with no saved copy yet go first, so a round cut short still reaches them next time.
    const have = new Set((await askCacheStats(cfg.slug))?.paths ?? []);
    const paths = [...listed.filter((p) => !have.has(p)), ...listed.filter((p) => have.has(p))];
    if (!paths.length || warming || store !== s) return;
    warming = true;
    const startedAt = Date.now();
    // Claimed before the round starts, so another tab doesn't run the same round.
    await s.meta.set("lastWarmAt", startedAt);
    try {
      // Each batch renews the lease; a page that closed (or a signed-out person) stops the round at the next batch.
      const hold = async (maxMs: number) => {
        if (store !== s) return false;
        try {
          await s.meta.set("warmLeaseUntil", Date.now() + maxMs);
          return true;
        } catch {
          return false;
        }
      };
      const done = await warmScreens(cfg.slug, paths, pace.gapMs, hold);
      if (store !== s) return;
      await s.meta.set("warmLeaseUntil", 0);
      if (store !== s) return;
      if (!done) {
        // No answer in time: a slow server may still be working through the round, so the claim stands and the
        // next round comes in ten minutes rather than now, on top of this one.
        return;
      }
      if (done.error) {
        // Cut short (the network went): try again on the next check.
        await s.meta.set("lastWarmAt", last ?? 0);
        return;
      }
      paths.forEach(rememberSaved);
      set({ warmedAt: startedAt });
    } finally {
      warming = false;
    }
  }

  /**
   * Something was saved (a write that went through, or the outbox sent items): the screen on show is saved again
   * in a moment, and the rest of the app's screens on the next round, at most a minute after the last one.
   */
  function noteChange() {
    changedAt = Date.now();
    if (changeTimer) window.clearTimeout(changeTimer);
    changeTimer = window.setTimeout(() => {
      changeTimer = null;
      if (!state.online) return;
      const path = location.pathname + location.search;
      if (!path.startsWith(`/hms/${cfg.slug}/`)) return;
      rememberSaved(path);
      void saveScreens(cfg.slug, [path]);
    }, 2500);
  }

  /**
   * Asks the browser not to clear this site's storage on its own (installed apps; a browser tab would show
   * a prompt in some browsers, so there it only checks). If storage isn't kept, a tip shows once per device.
   */
  async function keepStorage() {
    const storage = navigator.storage;
    if (!storage?.persisted) return;
    try {
      if (await storage.persisted()) return;
      const installed = isStandaloneApp();
      if (installed && storage.persist && (await storage.persist())) return;
      const TIP_KEY = "xyvoo-hms-storage-tip";
      if (localStorage.getItem(TIP_KEY)) return;
      localStorage.setItem(TIP_KEY, String(Date.now()));
      set({
        storageTip: installed
          ? "This device may clear saved screens when it runs short of space. Keep some space free so offline work stays safe."
          : "Install the app to keep offline work safe. A browser tab may clear its saved screens when the device runs short of space.",
      });
    } catch {
      /* storage questions are best effort */
    }
  }

  return {
    start,
    destroy() {
      runId++;
      if (changeTimer) window.clearTimeout(changeTimer);
      changeTimer = null;
      cleanups.splice(0).forEach((c) => c());
      if (getPinVault(cfg.slug) === pins) registerPinVault(cfg.slug, null);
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
    /** A change went through on the server: save this screen again, and the rest soon. */
    noteChange,
    /** A write is leaving for the server. The returned function is called with its result: until then, and for a moment after, the page won't reload by itself. */
    beginWrite(byPerson: boolean) {
      writesOnTheWay++;
      let ended = false;
      return (ok: boolean) => {
        if (ended) return;
        ended = true;
        writesOnTheWay--;
        if (!byPerson) return;
        // Refused (a PIN is needed, a field is wrong): what was typed is still on screen.
        if (!ok) {
          formDirty = true;
          return;
        }
        lastSavedAt = Date.now();
        try {
          localStorage.setItem(changeKey, String(lastSavedAt + (state.offsetMs ?? 0)));
        } catch {
          /* private mode */
        }
        if (state.fromCopy) set({ changedSince: changeAfter(state.asOf) });
        window.setTimeout(evaluateUpdate, SAVED_MESSAGE_MS + 100);
      };
    },
    /** The storage tip was shown. */
    dismissStorageTip: () => set({ storageTip: null }),
    /** Asks the server now whether it can be reached. */
    checkNow: checkStatus,
    async enqueue(input: Omit<Parameters<SyncEngine["enqueue"]>[0], "userId" | "slug" | "dept">) {
      if (!engine) throw new Error("Offline saving isn't available in this browser window.");
      const add = () => engine!.enqueue({ ...input, userId: cfg.userId, slug: cfg.slug, dept: cfg.app });
      let item: OutboxItem;
      try {
        item = await add();
      } catch (e) {
        if (!isQuotaError(e)) throw e;
        // Out of space: saved screens can be loaded again, a change can't. Make room from the saved screens, try once more.
        await trimSavedPages(cfg.slug, 10).catch(() => undefined);
        try {
          item = await add();
        } catch (again) {
          if (isQuotaError(again)) throw new OutboxFullError();
          throw again;
        }
      }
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
    /** Offline PINs: approvals and taking the keys with no connection (OF-8). */
    pins,
  };
}

