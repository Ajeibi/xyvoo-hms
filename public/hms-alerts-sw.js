/*
 * The one XYVOO HMS service worker. Scope /hms/ only, so it never controls the marketing site or the
 * storefront. The file keeps its old name and scope on purpose: replacing it in place keeps every
 * existing alert subscription working.
 *
 * It does four things:
 *   1. Push alerts: shows them and opens the right hotel page when one is tapped (unchanged).
 *   2. Keeps versioned build files and department icons on the device (stale-while-revalidate).
 *   3. Navigations go to the network first. Only when the network fails (or hangs for 30s on a real
 *      connection) does it show the department's data-free offline shell, which fills itself from the
 *      device's own store. A slow page is waited for, never swapped for the shell.
 *   4. Wakes open pages to send queued actions when Background Sync fires.
 * Its fetch handler also keeps the department apps installable.
 *
 * Never cached or intercepted: /api, /auth, print pages, and any signed-in HTML or RSC payload.
 * Bump CACHE_VERSION when these rules change; old caches are deleted on activate.
 */
const CACHE_VERSION = "v1";
const STATIC_CACHE = "xyvoo-hms-static-" + CACHE_VERSION;
const SHELL_CACHE = "xyvoo-hms-shell-" + CACHE_VERSION;
const MAX_STATIC = 200;
// Keep in step with the ?v= in src/app/(platform)/hms/[slug]/offline/[dept]/route.ts: bump both when the shell changes.
const SHELL_SCRIPT = "/hms-offline-shell.js?v=v3";
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);
// A slow answer is not "offline": navigations fall back to the shell only when the network actually fails.
// On a real connection a page that has sent nothing after this long is treated as a dead link (a hotel
// Wi-Fi that hangs instead of failing). A developer machine never gives up: the first compile can be slow.
const NAV_GIVE_UP_MS = LOCAL ? 0 : 30000;

// A new worker waits until the page says it is safe to switch (no unsent items, no half-filled form):
// the page sends SKIP_WAITING. The very first install has nothing to wait for and activates at once.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((c) => c.add(SHELL_SCRIPT))
      .catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith("xyvoo-hms-") && n !== STATIC_CACHE && n !== SHELL_CACHE).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

// Which department app each open window is. The pages tell us (HMS_APP_HELLO); a restarted worker forgets and learns again.
const windowApps = new Map();

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") self.skipWaiting();
  else if (data.type === "PRECACHE_SHELL") event.waitUntil(precacheShell(data));
  else if (data.type === "HMS_APP_HELLO" && event.source && typeof data.app === "string" && /^[a-z]{2,20}$/.test(data.app)) {
    windowApps.set(event.source.id, data.app);
  }
});

// Only hotel pages on this site can be opened from an alert.
const safeUrl = (path) => (typeof path === "string" && /^\/hms\/[a-z0-9-]+(\/[^\s]*)?$/i.test(path) ? path : "/hms");
const safeApp = (app) => (typeof app === "string" && /^[a-z]{2,20}$/.test(app) ? app : "");

/* ---------- Push ---------- */

// The icon badge: ask the server how many things are waiting for this person and show that number.
async function refreshBadge(path) {
  const hotel = /^\/hms\/([a-z0-9-]+)\//i.exec(path + "/");
  const nav = self.navigator;
  if (!hotel || !nav || typeof nav.setAppBadge !== "function") return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch("/api/hms/app/badge?slug=" + hotel[1], { credentials: "same-origin", cache: "no-store", signal: controller.signal });
    if (!res.ok) return;
    const json = await res.json();
    if (typeof json.count !== "number") return;
    if (json.count > 0) await nav.setAppBadge(json.count);
    else if (typeof nav.clearAppBadge === "function") await nav.clearAppBadge();
  } catch (e) {
    /* offline or signed out: leave the badge as it was */
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const url = safeUrl(data.url);
  const app = safeApp(data.app);
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(typeof data.title === "string" && data.title ? data.title : "XYVOO", {
        body: typeof data.body === "string" ? data.body : "",
        icon: app ? "/images/apps/" + app + "/icon-192.png" : "/images/xyvoo-icon-512.png",
        badge: app ? "/images/apps/" + app + "/monochrome-512.png" : "/images/xyvoo-icon-512.png",
        tag: typeof data.tag === "string" ? data.tag : undefined,
        data: { url, app },
        requireInteraction: false,
      }),
      refreshBadge(url),
      // Open pages refresh their own number and lists.
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => windows.forEach((w) => w.postMessage({ type: "BADGE_REFRESH" }))),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const info = event.notification.data || {};
  const url = new URL(info.url || "/hms", self.location.origin).href;
  const app = safeApp(info.app);
  event.waitUntil(
    (async () => {
      const windows = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
        (c) => c.url.startsWith(self.location.origin + "/hms/") && "focus" in c,
      );
      // The window of the right department app first; one we cannot place (the worker restarted) next. A window
      // of another department's app is left alone, so Kitchen is never turned into Housekeeping.
      const target = windows.find((c) => app && windowApps.get(c.id) === app) || windows.find((c) => !windowApps.has(c.id));
      if (target) {
        try {
          await target.focus();
          if ("navigate" in target) await target.navigate(url);
          return;
        } catch (e) {
          /* fall through to a new window */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

/* ---------- Background Sync: wake open pages (they hold the user's store and session) ---------- */

self.addEventListener("sync", (event) => {
  if (event.tag !== "hms-outbox") return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!windows.length) throw new Error("no open page"); // the browser tries again later
      windows.forEach((w) => w.postMessage({ type: "FLUSH_OUTBOX" }));
    })(),
  );
});

/* ---------- Offline shell ---------- */

const SHELL_PATH = /^\/hms\/([a-z0-9-]+)\/offline\/([a-z]+)$/i;

// Keeps one shell per hotel: the department the person works in. Only a genuine shell is kept (never a
// sign-in page the server redirected to).
async function precacheShell(data) {
  const path = typeof data.path === "string" ? data.path : "";
  const match = SHELL_PATH.exec(path);
  if (!match) return;
  try {
    const res = await fetch(path, { credentials: "same-origin", cache: "no-store" });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || res.redirected || res.headers.get("x-hms-offline-shell") !== "1" || !type.includes("text/html")) return;
    const cache = await caches.open(SHELL_CACHE);
    const prefix = "/hms/" + match[1] + "/offline/";
    for (const key of await cache.keys()) {
      if (new URL(key.url).pathname.startsWith(prefix)) await cache.delete(key);
    }
    await cache.put(path, res);
    const assets = await caches.open(STATIC_CACHE);
    await Promise.all(
      [SHELL_SCRIPT, "/images/apps/" + match[2].toLowerCase() + "/icon-192.png"].map((u) => assets.add(u).catch(() => undefined)),
    );
  } catch (e) {
    /* offline right now: the next page load tries again */
  }
}

async function shellFor(url) {
  const hotel = /^\/hms\/([a-z0-9-]+)(\/|$)/i.exec(url.pathname);
  if (!hotel) return null;
  const cache = await caches.open(SHELL_CACHE);
  const prefix = "/hms/" + hotel[1] + "/offline/";
  for (const key of await cache.keys()) {
    if (new URL(key.url).pathname.startsWith(prefix)) return cache.match(key);
  }
  return null;
}

const plainOffline = () =>
  new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline - XYVOO</title>' +
      "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;text-align:center;padding:1rem}button{min-height:44px;padding:.75rem 1.25rem;border:0;border-radius:.5rem;background:#0f172a;color:#fff;font:inherit;font-weight:600}</style></head>" +
      '<body><main><h1>You are offline</h1><p>XYVOO will open as soon as you are back online.</p><button type="button" onclick="location.reload()">Try again</button></main></body></html>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

// Fails at once when the network fails; otherwise waits, giving up only after ms (0 = never).
function fetchUnlessDead(request, ms) {
  if (!ms) return fetch(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function navigation(event) {
  try {
    return await fetchUnlessDead(event.request, NAV_GIVE_UP_MS);
  } catch (e) {
    const shell = await shellFor(new URL(event.request.url));
    return shell || plainOffline();
  }
}

/* ---------- Static files ---------- */

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(event.request);
  const fresh = fetch(event.request).then((res) => {
    if (res.ok && res.type === "basic") {
      event.waitUntil(cache.put(event.request, res.clone()).then(() => trim(cache, MAX_STATIC)).catch(() => undefined));
    }
    return res;
  });
  if (hit) {
    event.waitUntil(fresh.catch(() => undefined));
    return hit;
  }
  return fresh;
}

const isRsc = (req, url) => url.searchParams.has("_rsc") || req.headers.get("RSC") === "1" || req.headers.has("Next-Router-State-Tree");

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // Never touched: data, sign-in, print pages, and Next's page-data requests.
  if (path.startsWith("/api/") || path.startsWith("/auth/") || /\/print(\/|$)/.test(path) || isRsc(req, url)) return;

  if (req.mode === "navigate") {
    if (path.startsWith("/hms/")) event.respondWith(navigation(event));
    return;
  }
  // Build files carry their version in the name, so a kept copy is right. While developing they don't.
  if (path.startsWith("/_next/static/")) {
    if (!LOCAL) event.respondWith(staleWhileRevalidate(event));
    return;
  }
  if (path.startsWith("/images/apps/") || path.startsWith("/fonts/") || path === "/hms-offline-shell.js") {
    event.respondWith(staleWhileRevalidate(event));
  }
});
