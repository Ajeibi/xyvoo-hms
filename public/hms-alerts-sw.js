/*
 * The one XYVOO HMS service worker. Scope /hms/ only, so it never controls the marketing site or the
 * storefront. The file keeps its old name and scope on purpose: replacing it in place keeps every
 * existing alert subscription working.
 *
 * It does five things:
 *   1. Push alerts: shows them and opens the right hotel page when one is tapped (unchanged).
 *   2. Keeps build files and department icons on the device (stale-while-revalidate; network first while developing).
 *   3. Keeps a copy of every hotel page the signed-in person opens (or the app warms up), in a cache per person
 *      and hotel: xyvoo-pages-{slug}-{userId}. Navigations go to the network first; if it fails or takes longer
 *      than PAGE_WAIT_MS, the saved copy of the real page is shown, and the late network answer refreshes the
 *      copy. Offline, the page is the same screen as online (docs/HMS_OFFLINE_PLAN.md, OF-1).
 *   4. Client-side navigations (Next's RSC requests) are never cached: when they fail, Next falls back to a full
 *      page load by itself, which step 3 then answers from the saved copy (OF-0 decision).
 *   5. Wakes open pages to send queued actions when Background Sync fires.
 *
 * Only a real, signed-in hotel page is saved: it must carry the data-hms-page-user marker the hotel layout
 * renders, and the copy goes into that person's cache. Never cached: /api, /auth, print pages, downloads,
 * redirects and anything that is not HTML. Pages are wiped on sign-out, suspension and user switch
 * (src/lib/hms/pwa/offline/page-cache.ts).
 * Bump CACHE_VERSION when these rules change; old caches are deleted on activate.
 */
const CACHE_VERSION = "v3";
const STATIC_CACHE = "xyvoo-hms-static-" + CACHE_VERSION;
// Remembers whose pages are current for each hotel, so a restarted worker still knows when offline. Not tied to
// CACHE_VERSION on purpose: an update must not forget whose saved pages to show if the device is offline right after.
const ACTIVE_CACHE = "xyvoo-hms-active-v2";
const PAGE_PREFIX = "xyvoo-pages-";
const MAX_STATIC = 1500;
const MAX_PAGES = 300;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);
// How long a page may take before the saved copy is shown instead. A developer machine waits longer: the
// first compile of a page is slow and is not "offline".
const PAGE_WAIT_MS = LOCAL ? 10000 : 3000;
// Client-side navigations that hang this long are dropped, so Next falls back to a full page load (answered above).
const RSC_WAIT_MS = LOCAL ? 0 : 3000;
// With no saved copy, a page that has sent nothing after this long is treated as a dead link (0 = never).
const NAV_GIVE_UP_MS = LOCAL ? 0 : 30000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,80}$/i;
const pageCacheName = (slug, userId) => PAGE_PREFIX + slug.toLowerCase() + "-" + userId.toLowerCase();

// Developer test switch (localhost only): pretends every request the hotel pages make to this site fails, like
// a dropped connection, so offline can be tested in a browser that has no network toggle. Lost when the worker restarts.
let simulateOffline = false;

// A new worker takes over at once, so an old one (with its old offline rules) never lingers in a browser. Open
// pages are not reloaded under the person: each page reloads itself once when it is safe (no unsent items, no
// half-filled form; src/lib/hms/pwa/offline/offline-manager.ts), else it shows "Update available".
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          // Old build-file caches and the old offline shell's cache (xyvoo-hms-shell-*) go.
          .filter((n) => n.startsWith("xyvoo-hms-") && n !== STATIC_CACHE && n !== ACTIVE_CACHE)
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
      // A window still showing the old offline shell has no page code to reload itself: send it to the real page.
      const windows = await self.clients.matchAll({ type: "window" });
      await Promise.all(
        windows.map((w) => {
          const target = oldShellTarget(new URL(w.url).pathname);
          return target && "navigate" in w ? w.navigate(target).catch(() => undefined) : undefined;
        }),
      );
    })(),
  );
});

// Which department app each open window is. The pages tell us (HMS_APP_HELLO); a restarted worker forgets and learns again.
const windowApps = new Map();

self.addEventListener("message", (event) => {
  const data = event.data || {};
  const source = event.source;
  if (data.type === "SKIP_WAITING") self.skipWaiting();
  else if (data.type === "HMS_APP_HELLO" && source && typeof data.app === "string" && /^[a-z]{2,20}$/.test(data.app)) {
    windowApps.set(source.id, data.app);
  } else if (data.type === "HMS_SESSION" && SLUG.test(data.slug || "") && UUID.test(data.userId || "")) {
    event.waitUntil(setActive(data.slug, data.userId));
  } else if (data.type === "HMS_PAGES_WIPED" && SLUG.test(data.slug || "")) {
    event.waitUntil(clearActive(data.slug));
  } else if (data.type === "HMS_PAGE_SOURCE" && source) {
    const seen = servedFromCopy.get(source.id);
    source.postMessage({ type: "HMS_PAGE_SOURCE", fromCopy: Boolean(seen), asOf: seen ? seen.asOf : null, simulateOffline });
  } else if (data.type === "HMS_WARM" && Array.isArray(data.paths)) {
    event.waitUntil(warm(data, source));
  } else if (data.type === "HMS_CACHE_STATS" && source) {
    event.waitUntil(cacheStats(data, source));
  } else if (data.type === "HMS_TRIM_PAGES" && SLUG.test(data.slug || "")) {
    event.waitUntil(trimPages(data.slug, data.keep));
  } else if (data.type === "HMS_SIMULATE_OFFLINE" && LOCAL) {
    simulateOffline = Boolean(data.on);
    if (source) source.postMessage({ type: "HMS_SIMULATE_OFFLINE", on: simulateOffline });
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

/* ---------- Old offline shell addresses ---------- */

// The data-free offline shell (/hms/<hotel>/offline/<department>) is gone. Old installs, alert links and bookmarks
// still point there: send them to the department's home. Keep in step with homePath in src/lib/hms/pwa/apps.ts
// (the server route at that address redirects the same way when no worker is involved).
const OLD_SHELL = /^\/hms\/([a-z0-9-]{1,80})\/offline\/([a-z]+)\/?$/i;
const APP_HOMES = {
  reception: "frontdesk",
  housekeeping: "housekeeping/my-tasks",
  restaurant: "restaurant-bar",
  kitchen: "kitchen",
  maintenance: "maintenance",
  stores: "inventory",
  purchasing: "procurement",
  accounts: "accounts",
  cashier: "cashier",
  hr: "hr",
  outlet: "outlets",
  manager: "dashboard",
};
// Old links that named a section rather than an app (/offline/frontdesk) go to that section. Keep in step with
// SECTIONS in src/app/(platform)/hms/[slug]/offline/[dept]/route.ts.
const SECTIONS = ["frontdesk", "housekeeping", "restaurant-bar", "kitchen", "maintenance", "inventory", "procurement", "accounts", "cashier", "hr", "outlets", "reservations", "rooms", "guests", "reports", "dashboard"];
function oldShellTarget(pathname) {
  const m = OLD_SHELL.exec(pathname);
  if (!m) return null;
  const dept = m[2].toLowerCase();
  // There is no page at /hms/<hotel> itself, so anything unknown goes to the dashboard.
  const home = APP_HOMES[dept] || (SECTIONS.includes(dept) ? dept : "dashboard");
  return "/hms/" + m[1].toLowerCase() + "/" + home;
}

/* ---------- Saved pages (per person and hotel) ---------- */

// Which windows were answered from a saved copy, so their offline strip can say so (pages ask with HMS_PAGE_SOURCE).
const servedFromCopy = new Map();

const hotelOf = (pathname) => {
  const m = /^\/hms\/([a-z0-9-]+)(\/|$)/i.exec(pathname);
  return m ? m[1].toLowerCase() : null;
};

/** The key a page is saved under: its address without Next's _rsc marker or a #hash, query sorted. */
function pageKey(url) {
  const u = new URL(url);
  u.hash = "";
  u.searchParams.delete("_rsc");
  u.searchParams.sort();
  return u.origin + u.pathname + u.search;
}

const activeKey = (slug) => self.location.origin + "/__hms-active/" + slug.toLowerCase();

function isPageCacheOf(name, slug) {
  if (!name.startsWith(PAGE_PREFIX)) return false;
  const rest = name.slice(PAGE_PREFIX.length);
  return rest.length === slug.length + 37 && rest.startsWith(slug.toLowerCase() + "-") && UUID.test(rest.slice(-36));
}

async function setActive(slug, userId) {
  const cache = await caches.open(ACTIVE_CACHE);
  await cache.put(activeKey(slug), new Response(userId.toLowerCase(), { headers: { "Content-Type": "text/plain" } }));
  // Another person's pages for this hotel never stay next to the current person's.
  const keep = pageCacheName(slug, userId);
  const names = await caches.keys();
  await Promise.all(names.filter((n) => isPageCacheOf(n, slug) && n !== keep).map((n) => caches.delete(n)));
}

async function clearActive(slug) {
  const cache = await caches.open(ACTIVE_CACHE);
  await cache.delete(activeKey(slug));
}

async function activeUser(slug) {
  const cache = await caches.open(ACTIVE_CACHE);
  const hit = await cache.match(activeKey(slug));
  const id = hit ? (await hit.text()).trim() : "";
  return UUID.test(id) ? id : null;
}

/** Who a page belongs to: the hotel layout renders <span hidden data-hms-page-user=â€¦ data-hms-slug=â€¦ data-hms-as-of=â€¦>. */
function pageMarker(html, slug) {
  const m = /data-hms-page-user="([0-9a-f-]{36})"[^>]*?data-hms-slug="([a-z0-9-]+)"[^>]*?data-hms-as-of="(\d+)"/i.exec(html);
  if (!m || !UUID.test(m[1]) || m[2].toLowerCase() !== slug) return null;
  return { userId: m[1].toLowerCase(), asOf: Number(m[3]) };
}

/** Saves a page the network just gave us, if it is a real signed-in hotel page of the current person. Never throws. */
async function savePage(request, response, slug) {
  try {
    const type = response.headers.get("content-type") || "";
    if (response.status !== 200 || response.redirected || !type.includes("text/html")) return false;
    if (/attachment/i.test(response.headers.get("content-disposition") || "")) return false;
    const html = await response.text();
    const marker = pageMarker(html, slug);
    if (!marker) return false;
    const active = await activeUser(slug);
    // Someone other than the person this device is set up for: a fresh sign-in. Their page tells us
    // (HMS_SESSION), the old person's pages go, and saving starts then. Never mix the two.
    if (active && active !== marker.userId) return false;
    const headers = new Headers({ "Content-Type": type, "X-Hms-Saved-At": String(Date.now()), "X-Hms-As-Of": String(marker.asOf) });
    const cache = await caches.open(pageCacheName(slug, marker.userId));
    await cache.put(pageKey(request.url), new Response(html, { status: 200, headers }));
    if (!active) await setActive(slug, marker.userId);
    await trim(cache, MAX_PAGES);
    // A page saved without being shown (warm-up, or a late answer) needs its build files too, or offline it
    // opens without styles or scripts.
    await saveAssetsOf(html);
    return true;
  } catch (e) {
    return false;
  }
}

/** The scripts, styles and fonts a page names (/_next/static/...), saved if not kept yet. */
async function saveAssetsOf(html) {
  const found = new Set();
  // Quoted paths may hold brackets (route groups: app/(platform)/...); CSS url(...) paths can't, or the closing
  // bracket would be read as part of the name.
  const quoted = /["'](\/_next\/static\/[^"'\s\\]+)/g;
  const inUrl = /url\(\s*(\/_next\/static\/[^"'()\s\\]+)/g;
  for (const re of [quoted, inUrl]) {
    let m;
    while ((m = re.exec(html)) && found.size < 400) found.add(m[1].replace(/&amp;/g, "&"));
  }
  if (!found.size) return;
  const cache = await caches.open(STATIC_CACHE);
  for (const path of found) {
    try {
      if (await findStatic(cache, new URL(path, self.location.origin).href)) continue;
      const res = await net(path, { credentials: "same-origin" });
      if (res.ok && res.type === "basic") await cache.put(path, res);
    } catch (e) {
      return; // offline now: the next save tries again
    }
  }
  await trim(cache, MAX_STATIC);
}

async function savedPage(url, slug) {
  const userId = await activeUser(slug);
  if (!userId) return null;
  const cache = await caches.open(pageCacheName(slug, userId));
  return (await cache.match(pageKey(url), { ignoreVary: true })) || null;
}

const escapeHtml = (s) => s.replace(/[<>&"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

/** For a screen that was never saved: says so, with links to the screens this device does have. */
async function notSavedPage(slug) {
  let links = "";
  const userId = slug ? await activeUser(slug) : null;
  if (userId) {
    const cache = await caches.open(pageCacheName(slug, userId));
    const urls = (await cache.keys()).map((k) => new URL(k.url)).filter((u) => u.pathname.startsWith("/hms/"));
    urls.sort((a, b) => a.pathname.localeCompare(b.pathname));
    links = urls
      .slice(0, 60)
      .map((u) => {
        const label = u.pathname.replace(/^\/hms\/[^/]+\/?/, "").replace(/[-/]+/g, " ").trim() || "dashboard";
        return '<li><a href="' + escapeHtml(u.pathname + u.search) + '">' + escapeHtml(label) + "</a></li>";
      })
      .join("");
  }
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not saved on this device - XYVOO</title>' +
      "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;padding:1rem}main{max-width:28rem}h1{font-size:1.25rem}ul{padding-left:1.1rem;line-height:1.9}li::first-letter{text-transform:uppercase}a{color:#1d4ed8}button{min-height:44px;padding:.75rem 1.25rem;border:0;border-radius:.5rem;background:#0f172a;color:#fff;font:inherit;font-weight:600}</style></head>" +
      "<body><main><h1>You are offline</h1><p>This screen hasn't been saved on this device yet. It will be, the next time the app is online.</p>" +
      (links ? "<p>Screens you can open now:</p><ul>" + links + "</ul>" : "") +
      '<button type="button" onclick="location.reload()">Try again</button></main></body></html>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

/** fetch, failing at once while the developer switch is on. */
const net = (request, init) => (simulateOffline ? Promise.reject(new TypeError("offline (simulated)")) : fetch(request, init));

// Fails at once when the network fails; otherwise waits, giving up only after ms (0 = never).
function fetchUnlessDead(request, ms) {
  if (!ms) return net(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return net(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

const wait = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms));

async function navigation(event) {
  const req = event.request;
  const slug = hotelOf(new URL(req.url).pathname);
  const fromNetwork = fetchUnlessDead(req, NAV_GIVE_UP_MS).then((res) => {
    // Save a copy in the background; the page itself streams on untouched.
    if (slug) event.waitUntil(savePage(req, res.clone(), slug));
    return res;
  });
  fromNetwork.catch(() => undefined);
  const copy = slug ? savedPage(req.url, slug).catch(() => null) : Promise.resolve(null);
  const takeCopy = async () => {
    const hit = await copy;
    if (!hit) return null;
    if (event.resultingClientId) servedFromCopy.set(event.resultingClientId, { asOf: Number(hit.headers.get("X-Hms-As-Of")) || null });
    // The network may still answer later: that answer refreshes the copy (see above).
    event.waitUntil(fromNetwork.catch(() => undefined));
    return hit;
  };
  try {
    const first = await Promise.race([fromNetwork, wait(PAGE_WAIT_MS)]);
    if (first) return first;
    // Too slow: the saved copy if there is one, otherwise keep waiting for the network.
    return (await takeCopy()) || (await fromNetwork);
  } catch (e) {
    return (await takeCopy()) || notSavedPage(slug);
  }
}

/* ---------- Warm-up and cache numbers (asked for by the page, OF-2) ---------- */

/** Loads the given screens of this hotel in the background so they open offline. One at a time, gapMs apart. */
async function warm(data, source) {
  const slug = typeof data.slug === "string" && SLUG.test(data.slug) ? data.slug.toLowerCase() : null;
  if (!slug || simulateOffline) {
    if (source) source.postMessage({ type: "HMS_WARM_DONE", id: typeof data.id === "string" ? data.id.slice(0, 40) : null, saved: 0, skipped: 0, error: true, at: Date.now() });
    return;
  }
  const paths = data.paths
    .filter((p) => typeof p === "string" && p.startsWith("/hms/" + slug + "/") && !/\/(print|offline)(\/|$)/.test(p))
    .slice(0, 120);
  const gap = Math.max(0, Math.min(Number(data.gapMs) || 0, 10000));
  let saved = 0;
  let skipped = 0;
  let error = false;
  for (const path of paths) {
    try {
      const req = new Request(new URL(path, self.location.origin).href, { credentials: "same-origin", headers: { Accept: "text/html" } });
      const res = await net(req, { cache: "no-store" });
      if (await savePage(req, res, slug)) saved++;
      else skipped++;
    } catch (e) {
      error = true;
      break; // the network went: stop here, the next round tries again
    }
    if (gap) await wait(gap);
  }
  const id = typeof data.id === "string" ? data.id.slice(0, 40) : null;
  if (source) source.postMessage({ type: "HMS_WARM_DONE", id, saved, skipped, error, at: Date.now() });
}

// Space is short on the device (the page checks storage.estimate()): keep only the newest saved pages of this
// hotel. Saved pages are put again on every save, so the oldest are first. The outbox lives elsewhere (IndexedDB).
async function trimPages(slug, keep) {
  const n = Math.max(20, Math.min(Number(keep) || 0, MAX_PAGES));
  const userId = await activeUser(slug.toLowerCase());
  if (!userId) return;
  await trim(await caches.open(pageCacheName(slug.toLowerCase(), userId)), n);
}

async function cacheStats(data, source) {
  const slug = typeof data.slug === "string" && SLUG.test(data.slug) ? data.slug.toLowerCase() : null;
  const out = { type: "HMS_CACHE_STATS", pages: 0, pageBytes: 0, oldestAsOf: null, newestAsOf: null, paths: [], staticFiles: 0, staticBytes: 0 };
  try {
    const userId = slug ? await activeUser(slug) : null;
    if (userId) {
      const cache = await caches.open(pageCacheName(slug, userId));
      for (const key of await cache.keys()) {
        const res = await cache.match(key);
        if (!res) continue;
        const asOf = Number(res.headers.get("X-Hms-As-Of")) || 0;
        out.pages++;
        out.pageBytes += (await res.arrayBuffer()).byteLength;
        const u = new URL(key.url);
        out.paths.push(u.pathname + u.search);
        if (asOf && (!out.oldestAsOf || asOf < out.oldestAsOf)) out.oldestAsOf = asOf;
        if (asOf && (!out.newestAsOf || asOf > out.newestAsOf)) out.newestAsOf = asOf;
      }
    }
    if (data.withStatic) {
      const s = await caches.open(STATIC_CACHE);
      for (const key of await s.keys()) {
        const res = await s.match(key);
        if (!res) continue;
        out.staticFiles++;
        out.staticBytes += (await res.arrayBuffer()).byteLength;
      }
    }
  } catch (e) {
    /* partial numbers are fine */
  }
  source.postMessage(out);
}

/* ---------- Static files ---------- */

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

/**
 * A kept build file. Next asks for the same file as /[slug]/ (from the HTML) and as /%5Bslug%5D/ (from its
 * script loader), and while developing adds a changing ?v= stamp to styles: all of those count as the same file.
 */
async function findStatic(cache, request) {
  const url = request.url || String(request);
  const opts = { ignoreVary: true };
  const decoded = url.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
  const encoded = url.replace(/\[/g, "%5B").replace(/\]/g, "%5D");
  for (const u of [url, decoded, encoded]) {
    const hit = await cache.match(u, opts);
    if (hit) return hit;
  }
  if (!LOCAL) return null;
  for (const u of [decoded, encoded]) {
    const hit = await cache.match(u, { ignoreVary: true, ignoreSearch: true });
    if (hit) return hit;
  }
  return null;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await findStatic(cache, event.request);
  const fresh = net(event.request).then((res) => {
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

// While developing, build files keep their names between builds: the network first, the kept copy when offline.
async function networkFirst(event) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const res = await net(event.request);
    if (res.ok && res.type === "basic") {
      event.waitUntil(cache.put(event.request, res.clone()).then(() => trim(cache, MAX_STATIC)).catch(() => undefined));
    }
    return res;
  } catch (e) {
    const hit = await findStatic(cache, event.request);
    if (hit) return hit;
    throw e;
  }
}

// Client-side navigation data is never cached. When it fails (offline, or hanging), Next does a full page load.
async function rsc(event) {
  if (simulateOffline) return Response.error();
  if (!RSC_WAIT_MS) return fetch(event.request);
  try {
    return await fetchUnlessDead(event.request, RSC_WAIT_MS);
  } catch (e) {
    return Response.error();
  }
}

const isRsc = (req, url) => url.searchParams.has("_rsc") || req.headers.get("RSC") === "1" || req.headers.has("Next-Router-State-Tree");

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // The developer switch fails everything the hotel pages send this site, data and writes included.
  if (simulateOffline && (path.startsWith("/api/") || req.method !== "GET")) {
    event.respondWith(Response.error());
    return;
  }
  if (req.method !== "GET") return;
  // Never touched: data, sign-in and print pages.
  if (path.startsWith("/api/") || path.startsWith("/auth/") || /\/print(\/|$)/.test(path)) return;
  if (isRsc(req, url)) {
    if (path.startsWith("/hms/")) event.respondWith(rsc(event));
    return;
  }
  if (req.mode === "navigate") {
    const oldShell = oldShellTarget(path);
    if (oldShell) {
      event.respondWith(Response.redirect(new URL(oldShell, self.location.origin).href, 307));
      return;
    }
    if (path.startsWith("/hms/")) event.respondWith(navigation(event));
    return;
  }
  // Build files carry their version in the name, so a kept copy is right. While developing they don't.
  if (path.startsWith("/_next/static/")) {
    // The dev server's hot-reload files pass straight through, even with the test switch on: failing them makes
    // Next reload the page over and over (other edits keep arriving while offline is being tested).
    if (LOCAL && path.includes(".hot-update.")) return;
    event.respondWith(LOCAL ? networkFirst(event) : staleWhileRevalidate(event));
    return;
  }
  if (path.startsWith("/images/") || path.startsWith("/fonts/")) {
    event.respondWith(staleWhileRevalidate(event));
  }
});
