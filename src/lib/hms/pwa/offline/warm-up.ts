/*
 * Keeping the saved screens fresh (docs/HMS_OFFLINE_PLAN.md, OF-2, section 8). Pure rules, so they can be tested:
 * which screens a login keeps, when the next round is due, how fast to go on this network, and when space is short.
 */

/** A full round of saving every screen of the app. */
export const WARM_EVERY_MS = 10 * 60_000;
/** After a change, the next round comes sooner, but never more than once a minute. */
export const WARM_AFTER_CHANGE_MS = 60_000;
/** Most screens one login keeps (the worker also stops at 300 pages). */
export const MAX_WARM_SCREENS = 60;
/** Below this share of free space, old saved pages are trimmed. The outbox is never touched. */
export const LOW_SPACE_SHARE = 0.15;

/**
 * The screens this login keeps offline: its sidebar (which already holds only its own departments) plus its app's
 * shortcuts, in that order, under this hotel only. Print pages, the old offline pages and duplicates are left out.
 */
export function warmList(slug: string, paths: readonly (string | null | undefined)[], skip?: string | null): string[] {
  const root = `/hms/${slug}`;
  const out: string[] = [];
  for (const raw of paths) {
    if (!raw) continue;
    const path = raw.split("#")[0];
    if (path !== root && !path.startsWith(`${root}/`) && !path.startsWith(`${root}?`)) continue;
    if (/\/(print|offline)(\/|\?|$)/.test(path)) continue;
    if (path === skip || out.includes(path)) continue;
    out.push(path);
    if (out.length >= MAX_WARM_SCREENS) break;
  }
  return out;
}

/** Whether a round is due: never done, ten minutes gone, or a change since the last round and a minute gone. */
export function warmDue(now: number, lastWarmAt: number | null, changedAt: number | null): boolean {
  if (!lastWarmAt || lastWarmAt > now) return true;
  if (now - lastWarmAt >= WARM_EVERY_MS) return true;
  return Boolean(changedAt && changedAt > lastWarmAt && now - lastWarmAt >= WARM_AFTER_CHANGE_MS);
}

export type NetworkHint = { effectiveType?: string; saveData?: boolean } | null | undefined;
export type BatteryHint = { level: number; charging: boolean } | null | undefined;

export type WarmPace = { go: true; gapMs: number } | { go: false; reason: string };

/** How fast to save screens on this connection, or why to wait (data saver, 2G, low battery). */
export function warmPace(net: NetworkHint, battery: BatteryHint): WarmPace {
  if (net?.saveData) return { go: false, reason: "data saver is on" };
  if (net?.effectiveType === "slow-2g" || net?.effectiveType === "2g") return { go: false, reason: "the network is too slow" };
  if (battery && !battery.charging && battery.level < 0.2) return { go: false, reason: "the battery is low" };
  if (net?.effectiveType === "3g") return { go: true, gapMs: 3000 };
  return { go: true, gapMs: 600 };
}

/** True when less than 15% of the space the browser allows is left. */
export function lowOnSpace(usage: number | null | undefined, quota: number | null | undefined): boolean {
  if (!quota || quota <= 0 || usage == null) return false;
  return (quota - usage) / quota < LOW_SPACE_SHARE;
}

/** How many saved pages to keep when space is short: half, but never fewer than 20. */
export function pagesToKeep(pages: number): number {
  return Math.max(20, Math.floor(pages / 2));
}

export type OfflineReport = {
  pages: number;
  pageBytes: number;
  oldestAsOf: number | null;
  usage: number | null;
  quota: number | null;
  persisted: boolean | null;
};

/** The heartbeat's query string for the saved copy and storage (the Devices list shows it). */
export function reportQuery(r: OfflineReport): string {
  const parts = [`op=${Math.max(0, Math.round(r.pages))}`, `ob=${Math.max(0, Math.round(r.pageBytes))}`];
  if (r.oldestAsOf) parts.push(`oa=${Math.round(r.oldestAsOf)}`);
  if (r.usage != null) parts.push(`su=${Math.max(0, Math.round(r.usage))}`);
  if (r.quota != null) parts.push(`sq=${Math.max(0, Math.round(r.quota))}`);
  if (r.persisted != null) parts.push(`sp=${r.persisted ? 1 : 0}`);
  return `&${parts.join("&")}`;
}

const int = (v: string | null, max: number) => {
  if (v == null || !/^\d{1,16}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n <= max ? n : null;
};

/** The server's reading of that query string; anything malformed is dropped. */
export function parseReport(params: URLSearchParams, now = Date.now()) {
  const pages = int(params.get("op"), 100_000);
  if (pages == null) return null;
  const oldest = int(params.get("oa"), now + 86_400_000);
  const sp = params.get("sp");
  return {
    offline_pages: pages,
    offline_bytes: int(params.get("ob"), 1e15),
    offline_oldest_at: oldest && oldest > 1_500_000_000_000 ? new Date(oldest).toISOString() : null,
    storage_used: int(params.get("su"), 1e15),
    storage_quota: int(params.get("sq"), 1e15),
    storage_kept: sp === "1" ? true : sp === "0" ? false : null,
    offline_reported_at: new Date(now).toISOString(),
  };
}

export type DeviceOfflineColumns = NonNullable<ReturnType<typeof parseReport>>;

/** Changes this device holds that haven't reached the server, for the night audit (OF-10). */
export type PendingReport = { count: number; oldestAt: number | null };

export function pendingQuery(p: PendingReport): string {
  return `&pc=${Math.max(0, Math.round(p.count))}${p.count > 0 && p.oldestAt ? `&po=${Math.round(p.oldestAt)}` : ""}`;
}

/** The server's reading of the pending part; null when the device didn't send it. */
export function parsePending(params: URLSearchParams, now = Date.now()) {
  const count = int(params.get("pc"), 100_000);
  if (count == null) return null;
  const oldest = count > 0 ? int(params.get("po"), now + 86_400_000) : null;
  return {
    pending_changes: count,
    pending_oldest_at: oldest && oldest > 1_500_000_000_000 ? new Date(oldest).toISOString() : null,
    pending_reported_at: new Date(now).toISOString(),
  };
}

export type DevicePendingColumns = NonNullable<ReturnType<typeof parsePending>>;
