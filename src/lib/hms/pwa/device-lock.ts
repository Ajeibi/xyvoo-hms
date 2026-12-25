"use client";

/*
 * The screen lock, remembered on this device. The server decides whether a login is locked; this copy of the answer
 * is for what the server can't reach: a page opened from a saved copy, and other tabs already open.
 *
 * Kept as "locked:<server time>" or "open:<who unlocked it>".
 */

/** Fired on window when the screen is open again. */
export const SCREEN_OPENED_EVENT = "hms:screen-opened";

/**
 * True while this screen is locked, or locking. A page fetched then comes back empty (the server gives a locked login
 * nothing), which would wipe what is half-filled under the lock: anything that refreshes by itself must wait.
 */
export function screenLocked(): boolean {
  return Boolean(document.documentElement.dataset.hmsScreenLocked);
}

export function markScreenLocked(on: boolean) {
  const el = document.documentElement;
  if (on) {
    el.dataset.hmsScreenLocked = "1";
  } else if (el.dataset.hmsScreenLocked) {
    delete el.dataset.hmsScreenLocked;
    window.dispatchEvent(new Event(SCREEN_OPENED_EVENT));
  }
}

function isPageLoad(input: RequestInfo | URL, init?: RequestInit): boolean {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  return headers.has("rsc");
}

/**
 * Page loads asked for under the lock wait until it opens, whoever asks: a save that was still running, a new
 * version of the app, a page that refreshes itself. Sent now they would come back empty and take the form with them.
 */
export function holdPageLoads(exempt: () => boolean): { release: () => void; stop: () => void } {
  const send = window.fetch;
  let waiting: (() => void)[] = [];
  let on = true;
  const release = () => {
    const go = waiting;
    waiting = [];
    go.forEach((f) => f());
  };
  const held: typeof fetch = async (input, init) => {
    if (on && screenLocked() && !exempt() && isPageLoad(input, init)) await new Promise<void>((go) => waiting.push(go));
    return send.call(window, input, init);
  };
  window.fetch = held;
  window.addEventListener(SCREEN_OPENED_EVENT, release);
  return {
    release,
    stop: () => {
      on = false;
      window.removeEventListener(SCREEN_OPENED_EVENT, release);
      if (window.fetch === held) window.fetch = send;
      release();
    },
  };
}

const key = (slug: string) => `hms-lock:${slug.toLowerCase()}`;
const LOCKED_PAGE = "hms:page-locked";

function read(slug: string): string {
  try {
    return localStorage.getItem(key(slug)) ?? "";
  } catch {
    return "";
  }
}

function write(slug: string, value: string) {
  try {
    if (localStorage.getItem(key(slug)) !== value) localStorage.setItem(key(slug), value);
  } catch {
    /* storage unavailable: only this tab knows */
  }
}

const marker = () => document.querySelector<HTMLElement>("[data-hms-page-user]");

/** Whose page is on screen, from the marker the hotel layout renders. */
export function pageUser(): string | null {
  return marker()?.dataset.hmsPageUser ?? null;
}

/** serverDate: the lock answer's Date header. Pages carry the server's time too, so the device's clock doesn't matter. */
export function rememberLocked(slug: string, serverDate?: string | null) {
  const at = serverDate ? Date.parse(serverDate) : NaN;
  // The header has whole seconds only.
  write(slug, `locked:${Number.isFinite(at) ? at + 999 : Date.now()}`);
}

export function rememberOpened(slug: string, userId: string | null) {
  write(slug, `open:${userId ?? ""}`);
}

/**
 * Whether a remembered lock covers a page made at asOf: only one made before the lock. A page the server made
 * afterwards, and did not lock, means the lock is over. Pure, for tests.
 */
export function lockCovers(remembered: string, asOf: number | null): boolean {
  const at = /^locked:(\d+)$/.exec(remembered);
  return Boolean(at) && !(asOf && asOf > Number(at![1]));
}

export function lockOnDevice(slug: string): { locked: boolean; openedBy: string | null } {
  const el = marker();
  const value = read(slug);
  // The server drew the lock itself: other tabs should know, and this page shows it without our help.
  if (el?.dataset.hmsLocked) {
    if (!value.startsWith("locked:")) rememberLocked(slug);
    return { locked: false, openedBy: null };
  }
  const asOf = Number(el?.dataset.hmsAsOf) || null;
  if (lockCovers(value, asOf)) return { locked: true, openedBy: null };
  if (value.startsWith("locked:")) {
    write(slug, "");
    return { locked: false, openedBy: null };
  }
  return { locked: false, openedBy: value.startsWith("open:") ? value.slice(5) || null : null };
}

/** Calls back now, when another tab locks or unlocks, and when the person comes back to this one. */
export function watchDeviceLock(slug: string, onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === key(slug)) onChange();
  };
  const onBack = () => {
    if (document.visibilityState === "visible") onChange();
  };
  // The worker showed a saved copy, and the live page it was waiting for turned out to be locked.
  const onWorker = (e: MessageEvent) => {
    if (e.data?.type !== LOCKED_PAGE) return;
    rememberLocked(slug);
    onChange();
  };
  onChange();
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", onBack);
  document.addEventListener("visibilitychange", onBack);
  navigator.serviceWorker?.addEventListener("message", onWorker);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", onBack);
    document.removeEventListener("visibilitychange", onBack);
    navigator.serviceWorker?.removeEventListener("message", onWorker);
  };
}
