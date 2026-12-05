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
async function ask<T>(message: Record<string, unknown>, replyType: string, timeoutMs = 4000): Promise<T | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      resolve(null);
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.data?.type !== replyType) return;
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

export type PageSource = { fromCopy: boolean; asOf: number | null; simulateOffline: boolean };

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
