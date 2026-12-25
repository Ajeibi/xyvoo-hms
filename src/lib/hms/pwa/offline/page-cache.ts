/*
 * Page side of the saved hotel pages (docs/HMS_OFFLINE_PLAN.md, Layer 1). The service worker
 * (public/hms-alerts-sw.js) keeps a copy of each hotel page per person and hotel, in Cache Storage under
 * xyvoo-pages-{slug}-{userId}. This file tells it who is signed in, asks it to save screens, asks whether
 * this page came from a copy, and wipes the copies (sign-out, suspension, user switch).
 */

const PAGE_PREFIX = "xyvoo-pages-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const pageCacheName = (slug: string, userId: string) => `${PAGE_PREFIX}${slug.toLowerCase()}-${userId.toLowerCase()}`;

/** True for the page cache of any person at this hotel. */
export function isPageCacheOf(name: string, slug: string) {
  if (!name.startsWith(PAGE_PREFIX)) return false;
  const rest = name.slice(PAGE_PREFIX.length);
  const s = slug.toLowerCase();
  return rest.length === s.length + 37 && rest.startsWith(`${s}-`) && UUID.test(rest.slice(-36));
}

async function worker(): Promise<ServiceWorker | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
  try {
    const ready = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    return ready?.active ?? null;
  } catch {
    return null;
  }
}

async function post(message: Record<string, unknown>) {
  const w = await worker();
  w?.postMessage(message);
  return Boolean(w);
}

/** Asks the worker something and waits for its answer (null if none in time). */
async function ask<T>(message: Record<string, unknown>, replyType: string, timeoutMs = 4000, match?: (data: Record<string, unknown>) => boolean): Promise<T | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      resolve(null);
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.data?.type !== replyType || (match && !match(event.data))) return;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("message", onMessage);
      resolve(event.data as T);
    }
    navigator.serviceWorker.addEventListener("message", onMessage);
    void post(message).then((sent) => {
      if (!sent) {
        window.clearTimeout(timer);
        navigator.serviceWorker.removeEventListener("message", onMessage);
        resolve(null);
      }
    });
  });
}

/** Tells the worker whose pages are current for this hotel. Another person's saved pages go at once. */
export async function announceSession(slug: string, userId: string) {
  await post({ type: "HMS_SESSION", slug, userId });
  await dropOtherPeoplesPages(slug, userId);
}

/** Deletes saved pages of anyone but this person at this hotel (shared devices). */
export async function dropOtherPeoplesPages(slug: string, userId: string) {
  if (typeof caches === "undefined") return;
  try {
    const keep = pageCacheName(slug, userId);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => isPageCacheOf(n, slug) && n !== keep).map((n) => caches.delete(n)));
  } catch {
    /* nothing to drop */
  }
}

/** Throws away every saved page of this hotel on this device (sign-out, suspension). */
export async function wipeSavedPages(slug: string) {
  if (typeof caches === "undefined") return;
  try {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => isPageCacheOf(n, slug)).map((n) => caches.delete(n)));
  } catch {
    /* ignore */
  }
  await post({ type: "HMS_PAGES_WIPED", slug });
}

/** Asks the worker to save these screens in the background (one at a time, gapMs apart). */
export function saveScreens(slug: string, paths: string[], gapMs = 0) {
  if (!paths.length) return Promise.resolve(false);
  return post({ type: "HMS_WARM", slug, paths, gapMs });
}

export type WarmDone = { saved: number; skipped: number; error: boolean; at: number };

/** Screens per message to the worker: the browser stops a worker task after about five minutes. */
const WARM_BATCH = 4;

/**
 * Saves these screens one at a time and waits until the worker is done (null if it stopped answering). Sent in
 * small batches, each its own short worker task, so a slow server can't run one task past the browser's limit.
 */
export async function warmScreens(
  slug: string,
  paths: string[],
  gapMs: number,
  /** Called before each batch with how long it may take (the caller holds the round that long); false stops the round. */
  onBatch?: (maxMs: number) => Promise<boolean>,
): Promise<WarmDone | null> {
  const total: WarmDone = { saved: 0, skipped: 0, error: false, at: Date.now() };
  for (let i = 0; i < paths.length; i += WARM_BATCH) {
    const batch = paths.slice(i, i + WARM_BATCH);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Each screen on a slow server can take half a minute or more; past this the page stops waiting.
    const timeout = batch.length * (gapMs + 45_000) + 10_000;
    if (onBatch && !(await onBatch(timeout))) return null;
    const done = await ask<WarmDone>({ type: "HMS_WARM", slug, paths: batch, gapMs, id }, "HMS_WARM_DONE", timeout, (d) => d.id === id);
    if (!done) return null;
    total.saved += done.saved;
    total.skipped += done.skipped;
    total.at = done.at;
    if (done.error) return { ...total, error: true };
  }
  return total;
}

/** Space is short: keep only the newest `keep` saved pages of this hotel. */
export function trimSavedPages(slug: string, keep: number) {
  return post({ type: "HMS_TRIM_PAGES", slug, keep });
}

/** What became of the live page behind a saved copy: still coming, arrived (a reload shows it), or not coming. */
export type LivePage = "loading" | "ready" | "failed";
/** slow: the copy is on show because the server was late, not because it couldn't be reached. */
export type PageSource = { fromCopy: boolean; asOf: number | null; slow?: boolean; live?: LivePage | null; simulateOffline: boolean };

/** Whether the worker answered this page from a saved copy (and the time that copy was made). */
export function askPageSource() {
  return ask<PageSource>({ type: "HMS_PAGE_SOURCE" }, "HMS_PAGE_SOURCE", 2500);
}

export type CacheStats = {
  pages: number;
  pageBytes: number;
  oldestAsOf: number | null;
  newestAsOf: number | null;
  paths: string[];
  staticFiles: number;
  staticBytes: number;
};

export function askCacheStats(slug: string, withStatic = false) {
  return ask<CacheStats>({ type: "HMS_CACHE_STATS", slug, withStatic }, "HMS_CACHE_STATS", 15000);
}

/** When the page on screen was made on the server (ms), from the marker the hotel layout renders. */
export function pageAsOf(): number | null {
  if (typeof document === "undefined") return null;
  const raw = document.querySelector<HTMLElement>("[data-hms-as-of]")?.dataset.hmsAsOf;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}
