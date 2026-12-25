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
 *      than pageWaitMs(), the saved copy of the real page is shown, and the late network answer refreshes the
 *      copy. Offline, the page is the same screen as online (docs/HMS_OFFLINE_PLAN.md, OF-1).
 *      A slow server is not "offline": the page is told which of the two it was, and told again when the live
 *      page has arrived (HMS_LIVE_PAGE), so it can swap it in.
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
const LOCAL = /^((.+\.)?localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);
// How long a page may take before the saved copy is shown instead. A developer machine waits longer: the
// first compile of a page is slow and is not "offline".
// Waits are short only while the server is known to be unreachable: cutting off a server that is merely slow
// would put an old copy on screen right after a save.
let serverDown = false;
const pageWaitMs = () => (LOCAL ? 10000 : serverDown ? 3000 : 6000);
// Client-side navigations that hang this long are dropped, so Next falls back to a full page load (answered above).
const rscWaitMs = () => (LOCAL ? 0 : serverDown ? 3000 : 15000);
// With no saved copy, a page that has sent nothing after this long is treated as a dead link (0 = never).
const NAV_GIVE_UP_MS = LOCAL ? 0 : 30000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,80}$/i;
const pageCacheName = (slug, userId) => PAGE_PREFIX + slug.toLowerCase() + "-" + userId.toLowerCase();

// Developer test switch (localhost only): pretends every request the hotel pages make to this site fails, like
// a dropped connection, so offline can be tested in a browser that has no network toggle. Lost when the worker restarts.
let simulateOffline = false;
// The same for a slow server: every page and every write waits this long first.
let simulateSlowMs = 0;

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
    source.postMessage({ type: "HMS_PAGE_SOURCE", fromCopy: Boolean(seen), asOf: seen ? seen.asOf : null, slow: Boolean(seen && seen.slow), live: seen ? seen.live : null, simulateOffline });
  } else if (data.type === "HMS_WARM" && Array.isArray(data.paths)) {
    event.waitUntil(warm(data, source));
  } else if (data.type === "HMS_CACHE_STATS" && source) {
    event.waitUntil(cacheStats(data, source));
  } else if (data.type === "HMS_TRIM_PAGES" && SLUG.test(data.slug || "")) {
    event.waitUntil(trimPages(data.slug, data.keep));
  } else if (data.type === "HMS_SIMULATE_OFFLINE" && LOCAL) {
    simulateOffline = Boolean(data.on);
    if (source) source.postMessage({ type: "HMS_SIMULATE_OFFLINE", on: simulateOffline });
  } else if (data.type === "HMS_SIMULATE_SLOW" && LOCAL) {
    simulateSlowMs = Math.max(0, Math.min(Number(data.ms) || 0, 60000));
    if (source) source.postMessage({ type: "HMS_SIMULATE_SLOW", ms: simulateSlowMs });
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

// Which windows were answered from a saved copy, so their offline strip can say so (pages ask with HMS_PAGE_SOURCE):
// { asOf, slow, live }. slow: the server hadn't failed, it was only late. live: what became of the late answer
// ("loading", then "ready" or "failed"; null when the network had failed).
const servedFromCopy = new Map();

// Live pages that arrived after their saved copy was shown: page key -> { started, at }. The reload that follows
// takes the page from here instead of asking a slow server again. Used once, for a short while.
const justLive = new Map();
const LIVE_FOR_MS = 20000;
// When this device last sent a change. A page asked for before that may not show the change.
let lastWriteAt = 0;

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
  // The layout marks a locked page, right after the time it was made.
  const locked = /^[^>]*data-hms-locked=/.test(html.slice(m.index + m[0].length, m.index + m[0].length + 200));
  return { userId: m[1].toLowerCase(), asOf: Number(m[3]), locked };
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
    // A locked screen is never kept: opened later, it would say "Screen locked" when it no longer is.
    if (marker.locked) return "locked";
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
  const hit = await cache.match(pageKey(url), { ignoreVary: true });
  // Copies of a locked screen kept before savePage refused them.
  if (hit && /<h2[^>]*>Screen locked</.test(await hit.clone().text())) {
    await cache.delete(pageKey(url), { ignoreVary: true });
    return null;
  }
  return hit || null;
}

const escapeHtml = (s) => s.replace(/[<>&"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

/** "frontdesk" -> "Front Desk", "night-audit" -> "Night audit". */
function screenName(part) {
  const known = { frontdesk: "Front Desk", hr: "HR", "restaurant-bar": "Restaurant & Bar", "my-tasks": "My tasks", pos: "POS" };
  if (known[part]) return known[part];
  const words = part.replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The screens this device has kept, as links: main screens first, then the rest by department. Single records (an id in the address) are left out. */
async function savedScreens(slug) {
  const userId = slug ? await activeUser(slug) : null;
  if (!userId) return "";
  const cache = await caches.open(pageCacheName(slug, userId));
  const byPath = new Map();
  for (const key of await cache.keys()) {
    const u = new URL(key.url);
    const parts = u.pathname.split("/").filter(Boolean).slice(2);
    if (!u.pathname.startsWith("/hms/") || parts.some((p) => UUID.test(p))) continue;
    const seen = byPath.get(u.pathname);
    // The plain screen rather than one with filters in its address, when both are kept.
    if (!seen || (seen.search && !u.search)) byPath.set(u.pathname, { parts, search: u.search });
  }
  let main = "";
  const more = new Map();
  for (const path of [...byPath.keys()].sort()) {
    const { parts, search } = byPath.get(path);
    const section = parts[0] || "dashboard";
    const label = parts.length > 1 ? parts.slice(1).map(screenName).join(" / ") : screenName(section);
    const link = '<a class="chip" href="' + escapeHtml(path + search) + '">' + escapeHtml(label) + "</a>";
    if (parts.length > 1) more.set(section, (more.get(section) || "") + link);
    else main += link;
  }
  const rest = [...more].map(([section, links]) => "<details><summary>More in " + escapeHtml(screenName(section)) + '</summary><div class="chips">' + links + "</div></details>");
  return (main ? '<div class="chips">' + main + "</div>" : "") + rest.join("");
}

// The logo is kept inside the page: with no connection, nothing else can be fetched.
const LOGO = "data:image/webp;base64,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";
const NOT_SAVED_CSS =
  "*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.5rem;padding:2rem 1rem;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;line-height:1.5;background:#f4f8fc;color:#000d1f}" +
  ".logo{width:140px;height:auto}main{width:100%;max-width:34rem;background:#fff;border:1px solid #e2e8f0;border-radius:1rem;box-shadow:0 8px 30px rgba(0,13,31,.06);overflow:hidden}.top{padding:2rem 1.5rem;text-align:center}" +
  ".icon{display:inline-flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:50%;background:#e6f2fc;color:#007edf}h1{margin:1rem 0 .5rem;font-size:1.375rem;line-height:1.3}p{margin:0;color:#475569;font-size:.9375rem}" +
  ".actions{display:flex;flex-wrap:wrap;justify-content:center;gap:.75rem;margin-top:1.5rem}button{min-height:44px;padding:0 1.25rem;border-radius:.5rem;border:1px solid #cbd5e1;background:#fff;color:#000d1f;font:inherit;font-size:.9375rem;font-weight:600;cursor:pointer}button.main{border-color:#0069ba;background:#0069ba;color:#fff}button:hover{filter:brightness(.95)}" +
  "a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #7cc0f5;outline-offset:2px}.note{margin-top:1rem;font-size:.8125rem;color:#64748b}.saved{padding:1.25rem 1.5rem 1.5rem;border-top:1px solid #e2e8f0;background:#fafcfe}h2{margin:0 0 .75rem;font-size:.9375rem}.chips+details{margin-top:1rem}details{border-top:1px solid #e2e8f0}details .chips{padding-bottom:1rem}summary{padding:.75rem 0;font-size:.875rem;font-weight:600;color:#334155;cursor:pointer}" +
  ".chips{display:flex;flex-wrap:wrap;gap:.5rem}.chip{display:inline-flex;align-items:center;min-height:40px;padding:0 .875rem;border:1px solid #d5e3f0;border-radius:.5rem;background:#fff;color:#0069ba;font-size:.875rem;font-weight:500;text-decoration:none}.chip:hover{background:#e6f2fc}";
const NOT_SAVED_ICONS = {
  offline: '<path d="M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.7M19 12.9a10 10 0 0 0-2-1.5M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8a15 15 0 0 0-11.3-3.8M12 20h.01"/>',
  slow: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  unreachable: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
};

/**
 * The screen shown when a page can't be opened and no copy of it is kept on this device. Says which it is: the
 * device is offline, the server is too slow, or it can't be reached. Tries again by itself once the server answers.
 */
async function notSavedPage(slug, error) {
  const why = simulateOffline || !self.navigator.onLine ? "offline" : error && error.name === "AbortError" ? "slow" : "unreachable";
  const [title, text] = {
    offline: ["You are offline", "This screen isn&#39;t saved on this device yet, so it can&#39;t open without a connection."],
    slow: ["This is taking longer than usual", "You are connected, but this screen hasn&#39;t answered yet. Give it a moment and try again."],
    unreachable: ["Can&#39;t reach XYVOO", "Your device is connected, but the server isn&#39;t answering. Nothing you saved is lost."],
  }[why];
  const links = await savedScreens(slug).catch(() => "");
  // The check asks for this small file, not the page itself. Off while the developer switch is on, or it would loop.
  const script =
    "addEventListener('online',function(){location.reload()});" +
    (simulateOffline
      ? ""
      : "setInterval(function(){if(document.hidden)return;fetch('/hms-alerts-sw.js',{method:'HEAD',cache:'no-store'}).then(function(r){if(r.ok)location.reload()}).catch(function(){})},15000);");
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + " - XYVOO</title><style>" + NOT_SAVED_CSS + "</style></head><body>" +
      '<img class="logo" src="' + LOGO + '" alt="XYVOO"><main><div class="top"><span class="icon"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + NOT_SAVED_ICONS[why] + "</svg></span>" +
      "<h1>" + title + "</h1><p>" + text + '</p><div class="actions"><button type="button" class="main" onclick="location.reload()">Try again</button><button type="button" onclick="history.back()">Go back</button></div>' +
      '<p class="note">This page opens by itself when the connection is back.</p></div>' +
      (links ? '<div class="saved"><h2>Screens you can open now</h2>' + links + "</div>" : "") +
      "</main><script>" + script + "</script></body></html>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

/** fetch, failing at once while the developer switch is on. */
const net = (request, init) => (simulateOffline ? Promise.reject(new TypeError("offline (simulated)")) : fetch(request, init));

const wait = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms));

// Fails at once when the network fails; otherwise waits, giving up only after ms (0 = never). Remembers whether
// the server answers, which decides how long the next page may take.
async function fetchUnlessDead(request, ms) {
  const controller = new AbortController();
  const timer = ms ? setTimeout(() => controller.abort(), ms) : null;
  try {
    if (simulateSlowMs && !simulateOffline) await wait(simulateSlowMs);
    const res = await net(request, ms ? { signal: controller.signal } : undefined);
    serverDown = false;
    return res;
  } catch (e) {
    // A request the page itself dropped (the person moved on) says nothing about the server.
    if (controller.signal.aborted || !request.signal || !request.signal.aborted) serverDown = true;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Tells the window showing a saved copy what became of the live page. */
async function tellLive(clientId, seen, live) {
  seen.live = live;
  const client = clientId ? await self.clients.get(clientId).catch(() => null) : null;
  if (client) client.postMessage({ type: "HMS_LIVE_PAGE", live });
}

async function navigation(event) {
  const req = event.request;
  const slug = hotelOf(new URL(req.url).pathname);
  const key = pageKey(req.url);
  const started = Date.now();
  const copy = slug ? savedPage(req.url, slug).catch(() => null) : Promise.resolve(null);
  // The live page of this address came in moments ago, behind the copy the window was showing: it is the answer,
  // unless a change was sent after it was asked for.
  const arrived = justLive.get(key);
  justLive.delete(key);
  if (arrived && started - arrived.at < LIVE_FOR_MS && lastWriteAt < arrived.started) {
    const live = await copy;
    if (live) return live;
  }
  let saved = Promise.resolve(false);
  const fromNetwork = fetchUnlessDead(req, NAV_GIVE_UP_MS).then((res) => {
    // Save a copy in the background; the page itself streams on untouched.
    if (slug) {
      saved = savePage(req, res.clone(), slug);
      event.waitUntil(saved);
    }
    return res;
  });
  fromNetwork.catch(() => undefined);
  const takeCopy = async (slow) => {
    const hit = await copy;
    if (!hit) return null;
    const id = event.resultingClientId;
    const seen = { asOf: Number(hit.headers.get("X-Hms-As-Of")) || null, slow, live: slow ? "loading" : null };
    if (id) servedFromCopy.set(id, seen);
    // The network may still answer later: that answer refreshes the copy (see above), and the window hears of it.
    if (slow) {
      event.waitUntil(
        fromNetwork.then(
          async (res) => {
            const kept = await saved;
            if (kept === "locked") {
              const client = id ? await self.clients.get(id).catch(() => null) : null;
              if (client) client.postMessage({ type: "hms:page-locked" });
              return tellLive(id, seen, "failed");
            }
            if (kept) justLive.set(key, { started, at: Date.now() });
            await tellLive(id, seen, res.status >= 500 ? "failed" : "ready");
          },
          () => tellLive(id, seen, "failed"),
        ),
      );
    }
    return hit;
  };
  try {
    const first = await Promise.race([fromNetwork, wait(pageWaitMs())]);
    if (first) return first;
    // Too slow: the saved copy if there is one, otherwise keep waiting for the network.
    return (await takeCopy(true)) || (await fromNetwork);
  } catch (e) {
    return (await takeCopy(false)) || notSavedPage(slug, e);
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
      if ((await savePage(req, res, slug)) === true) saved++;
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
  try {
    return await fetchUnlessDead(event.request, rscWaitMs());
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
  if (req.method !== "GET") {
    if (req.method !== "HEAD") lastWriteAt = Date.now();
    if (simulateSlowMs) event.respondWith(wait(simulateSlowMs).then(() => fetch(req)));
    return;
  }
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
