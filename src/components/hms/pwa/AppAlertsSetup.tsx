"use client";

import { useEffect, useRef, useState } from "react";
import { BellRing } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import type { AlertChoices } from "@/lib/hms/notification-preferences";
import { badgeSupported, devicePushState, enableDevicePush, isInstalledApp, pushSupported, rebindDevicePush, showBadge } from "@/lib/hms/pwa/push-client";

/*
 * Mounted once for a signed-in person inside the HMS. It does three small jobs for an installed app:
 *   1. Keeps the icon badge (open tasks, tickets, requests) up to date while the app is open.
 *   2. Tells the service worker which department app each window is, so a tapped alert can open the right one.
 *   3. After sign-in, offers to switch alerts on for this device, with one line of reason. The permission
 *      request only ever comes from the person tapping the button (iPhone refuses anything else).
 */

type Prefs = {
  pushPublicKey: string | null;
  groups: { key: keyof AlertChoices }[];
  choices: AlertChoices;
};

const askedKey = (slug: string, userId: string) => `xyvoo-hms-push-asked:${slug}:${userId}`;

export function AppAlertsSetup({ slug, userId, app }: { slug: string; userId: string; app: string }) {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [busy, setBusy] = useState(false);
  const installed = useRef(false);

  // 1. Icon badge.
  useEffect(() => {
    installed.current = isInstalledApp();
    if (!installed.current || !badgeSupported()) return;
    let stopped = false;
    const refresh = async () => {
      if (stopped || document.visibilityState !== "visible" || !navigator.onLine) return;
      try {
        const res = await fetch(`/api/hms/app/badge?slug=${encodeURIComponent(slug)}`, { cache: "no-store", credentials: "same-origin" });
        if (res.status === 401 || res.status === 403) return void showBadge(0);
        if (!res.ok) return;
        const json = (await res.json()) as { count: number | null };
        await showBadge(json.count);
      } catch {
        /* offline: keep the number we had */
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    const onWorker = (e: MessageEvent) => {
      if (e.data?.type === "BADGE_REFRESH") void refresh();
    };
    navigator.serviceWorker?.addEventListener("message", onWorker);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      navigator.serviceWorker?.removeEventListener("message", onWorker);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [slug]);

  // 2. Tell the worker which app this window is.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const hello = () => navigator.serviceWorker.controller?.postMessage({ type: "HMS_APP_HELLO", app });
    hello();
    document.addEventListener("visibilitychange", hello);
    navigator.serviceWorker.addEventListener("controllerchange", hello);
    return () => {
      document.removeEventListener("visibilitychange", hello);
      navigator.serviceWorker.removeEventListener("controllerchange", hello);
    };
  }, [app]);

  // 3. The offer. Only in an installed app, only when this device is not already on, and only until they answer.
  useEffect(() => {
    if (!isInstalledApp() || !pushSupported()) return;
    let cancelled = false;
    (async () => {
      const state = await devicePushState();
      if (state === "on") return void rebindDevicePush(slug);
      if (state !== "off" || Notification.permission !== "default") return;
      try {
        if (localStorage.getItem(askedKey(slug, userId))) return;
      } catch {
        /* storage blocked: ask anyway */
      }
      // Fetched now, not on the tap, so the permission request can be the first thing the tap does.
      const res = await fetch(`/api/hotel/notifications/preferences?slug=${encodeURIComponent(slug)}`, { cache: "no-store" }).catch(() => null);
      if (!res?.ok || cancelled) return;
      const json = (await res.json()) as Prefs;
      if (json.pushPublicKey && !cancelled) setPrefs(json);
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, userId]);

  if (!prefs) return null;

  const remember = () => {
    try {
      localStorage.setItem(askedKey(slug, userId), "1");
    } catch {
      /* ignore */
    }
  };

  const turnOn = async () => {
    if (!prefs.pushPublicKey) return;
    setBusy(true);
    try {
      const state = await enableDevicePush(slug, prefs.pushPublicKey);
      remember();
      if (state !== "on") {
        setPrefs(null);
        return;
      }
      // Having said yes to alerts on this device, they should get some: switch Push on for their own groups when none has it.
      const hasPush = prefs.groups.some((g) => prefs.choices[g.key].push);
      if (!hasPush) {
        const choices = { ...prefs.choices };
        for (const g of prefs.groups) choices[g.key] = { ...choices[g.key], push: true };
        await fetch("/api/hotel/notifications/preferences", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug, scope: "me", choices }),
        }).catch(() => undefined);
      }
      toastSuccess("Alerts are on for this device", "Change what you get any time under Notifications, My alerts.");
      setPrefs(null);
    } catch {
      toastError("Could not switch alerts on", "Check that notifications are allowed for this app, then try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="region" aria-label="Turn on alerts" className="fixed inset-x-3 bottom-3 z-[60] mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-4 shadow-xl">
      <div className="flex items-start gap-3">
        <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" aria-hidden />
        <p className="text-sm text-slate-800">Get an alert on this device when a task, ticket or request is for you, even when the app is closed.</p>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          className="min-h-11 rounded-lg px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          onClick={() => {
            remember();
            setPrefs(null);
          }}
        >
          Not now
        </button>
        <button
          type="button"
          disabled={busy}
          className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
          onClick={turnOn}
        >
          {busy ? "Turning on…" : "Turn on alerts"}
        </button>
      </div>
    </div>
  );
}
