/** Browser-side facts about this device, used by the install page and the installed app's heartbeat. */

export type BeaconPlatform = "android" | "ios" | "windows" | "mac" | "linux" | "other";

export function beaconPlatform(): BeaconPlatform {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "android";
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? "ios" : "mac";
  if (/Linux/.test(ua)) return "linux";
  return "other";
}

export function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** A short, harmless description such as "Chrome on Windows". No model numbers, no identifiers. */
export function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  const os = { android: "Android", ios: "iPhone or iPad", windows: "Windows", mac: "Mac", linux: "Linux", other: "device" }[beaconPlatform()];
  return `${browser} on ${os}`;
}

const KEY = "xyvoo-device-id";

/** A random id kept on this device only, so repeat visits update one row instead of adding new ones. */
export function getDeviceId(): string | null {
  try {
    let id = localStorage.getItem(KEY);
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}
