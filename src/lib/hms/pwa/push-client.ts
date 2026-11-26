/*
 * The browser side of HMS push, shared by "My alerts" and the in-app prompt: is this device able to get
 * push, is it switched on, turn it on, turn it off. The one HMS worker (scope /hms/) holds the subscription.
 */

export const HMS_WORKER_URL = "/hms-alerts-sw.js";
export const HMS_WORKER_SCOPE = "/hms/";

export type DevicePushState = "unsupported" | "blocked" | "off" | "on";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** True inside an installed app (Android, desktop and iPhone Home Screen). */
export const isInstalledApp = () =>
  typeof window !== "undefined" &&
  (window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

function urlBase64ToUint8Array(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export async function devicePushState(): Promise<DevicePushState> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  try {
    const reg = await navigator.serviceWorker.getRegistration(HMS_WORKER_SCOPE);
    return (await reg?.pushManager.getSubscription()) ? "on" : "off";
  } catch {
    return "off";
  }
}

/**
 * Asks for permission (call it from a tap: iPhone refuses otherwise), subscribes this device and tells the server.
 * Returns the new state; throws when saving to the server fails.
 */
export async function enableDevicePush(slug: string, publicKey: string): Promise<DevicePushState> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "blocked" : "off";
  const reg =
    (await navigator.serviceWorker.getRegistration(HMS_WORKER_SCOPE)) ??
    (await navigator.serviceWorker.register(HMS_WORKER_URL, { scope: HMS_WORKER_SCOPE, updateViaCache: "none" }));
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
  const res = await fetch("/api/hotel/notifications/devices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug, subscription: sub.toJSON() }),
  });
  if (!res.ok) throw new Error("save failed");
  return "on";
}

/**
 * A device already switched on is handed to whoever is signed in now (a shared phone changes hands), so the
 * previous person's alerts stop landing on it. Quiet when push is off here.
 */
export async function rebindDevicePush(slug: string): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration(HMS_WORKER_SCOPE);
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await fetch("/api/hotel/notifications/devices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, subscription: sub.toJSON() }),
    });
  } catch {
    /* offline: the next visit tries again */
  }
}

/** Removes this device's subscription from the server and the browser. Quiet when there is nothing to remove. */
export async function disableDevicePush(slug: string): Promise<void> {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration(HMS_WORKER_SCOPE);
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await fetch("/api/hotel/notifications/devices", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, endpoint: sub.endpoint }),
      keepalive: true,
    }).catch(() => undefined);
    await sub.unsubscribe();
  } catch {
    /* nothing to remove */
  }
}

/* ---------- Icon badge (Badging API) ---------- */

type BadgeNav = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export const badgeSupported = () => typeof navigator !== "undefined" && typeof (navigator as BadgeNav).setAppBadge === "function";

export async function showBadge(count: number | null) {
  if (!badgeSupported()) return;
  const nav = navigator as BadgeNav;
  try {
    if (count && count > 0) await nav.setAppBadge!(count);
    else await nav.clearAppBadge?.();
  } catch {
    /* the platform refused (no permission yet): not worth showing anyone */
  }
}
