/*
 * The one XYVOO HMS service worker. Scope /hms/ only, so it never controls the marketing site or the
 * storefront. The file keeps its old name and scope on purpose: replacing it in place keeps every
 * existing alert subscription working.
 *
 * It does four things:
 *   1. Push alerts: shows them and opens the right hotel page when one is tapped (unchanged).
 *   2. Keeps versioned build files and department icons on the device (stale-while-revalidate).
 *   3. Navigations go to the network first. If there is no answer within a few seconds, it shows the
 *      department's data-free offline shell, which fills itself from the device's own store.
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
const SHELL_SCRIPT = "/hms-offline-shell.js?v=" + CACHE_VERSION;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);
// Long on a developer machine (the first compile of a page can be slow), short on a real hotel connection.
const NAV_TIMEOUT_MS = LOCAL ? 30000 : 5000;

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

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") self.skipWaiting();
  else if (data.type === "PRECACHE_SHELL") event.waitUntil(precacheShell(data));
});

// Only hotel pages on this site can be opened from an alert.
const safeUrl = (path) => (typeof path === "string" && /^\/hms\/[a-z0-9-]+(\/[^\s]*)?$/i.test(path) ? path : "/hms");

/* ---------- Push (unchanged behaviour) ---------- */

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" && data.title ? data.title : "XYVOO", {
      body: typeof data.body === "string" ? data.body : "",
      icon: "/images/xyvoo-icon-512.png",
      badge: "/images/xyvoo-icon-512.png",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      data: { url: safeUrl(data.url) },
      requireInteraction: false,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/hms", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (client.url.startsWith(self.location.origin + "/hms/") && "focus" in client) {
          await client.focus();
          if ("navigate" in client) await client.navigate(url);
          return;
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

function withTimeout(request, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function navigation(event) {
  try {
    return await withTimeout(event.request, NAV_TIMEOUT_MS);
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
