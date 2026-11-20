"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Download, LogOut, MonitorSmartphone, Share, SquarePlus, TriangleAlert } from "lucide-react";

type InstallApp = {
  id: string;
  name: string;
  shortName: string;
  description: string;
  themeColor: string;
  backgroundColor: string;
  iconSrc: string;
  startPath: string;
};

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
type Platform = "ios" | "mac-safari" | "other";

const DENIED_TEXT: Record<string, string> = {
  expired: "This install link has expired. Ask your manager to send a new one.",
  revoked: "This install link was cancelled. Ask your manager to send a new one.",
  invalid: "This install link is not valid. Ask your manager to send you a new one.",
  missing: "You need an install link from your manager to add this app.",
};

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  const iPadOs = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || iPadOs) return "ios";
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua)) return "mac-safari";
  return "other";
}

function beaconPlatform() {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "android";
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? "ios" : "mac";
  if (/Linux/.test(ua)) return "linux";
  return "other";
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function InstallAppClient({
  slug,
  app,
  hotelName,
  allowed,
  denied,
  isAdminSession,
}: {
  slug: string;
  app: InstallApp;
  hotelName: string | null;
  allowed: boolean;
  denied: string | null;
  isAdminSession: boolean;
}) {
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [standalone, setStandalone] = useState(false);

  useEffect(() => {
    setPlatform(detectPlatform());
    setStandalone(isStandalone());
    if (!allowed) return;
    // A worker with a fetch handler (the HMS one, scope /hms/) is part of what makes the app installable.
    void navigator.serviceWorker?.register("/hms-alerts-sw.js", { scope: "/hms/", updateViaCache: "none" }).catch(() => {});
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
      // Anonymous: hotel, app and platform only.
      void fetch("/api/hms-app/installed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, appId: app.id, platform: beaconPlatform() }),
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [allowed, app.id, slug]);

  async function install() {
    if (!prompt) return;
    await prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    if (choice?.outcome !== "accepted") return;
    setPrompt(null);
  }

  const card = "mx-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm";
  const button =
    "inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-base font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

  return (
    <main className="min-h-screen px-4 py-10" style={{ background: app.backgroundColor }}>
      <div className={card}>
        <div className="flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={app.iconSrc} alt="" width={72} height={72} className="h-[72px] w-[72px] rounded-2xl" />
          <div>
            <h1 className="text-xl font-bold text-slate-900">{app.name}</h1>
            {hotelName ? <p className="text-sm text-slate-600">{hotelName}</p> : null}
          </div>
        </div>
        <p className="mt-4 text-sm text-slate-700">{app.description}</p>

        {!allowed ? (
          <div role="alert" className="mt-5 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>{DENIED_TEXT[denied ?? "missing"] ?? DENIED_TEXT.missing}</p>
          </div>
        ) : standalone ? (
          <p className="mt-5 flex items-center gap-2 text-sm font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" aria-hidden /> You are already using the app.
          </p>
        ) : installed ? (
          <div className="mt-5 space-y-4">
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4" aria-hidden /> {app.shortName} is installed. Open it from your apps or desktop.
            </p>
            {isAdminSession ? (
              <form method="post" action="/auth/logout" className="space-y-2">
                <p className="text-sm text-slate-700">
                  You are signed in as an admin on this device. Sign out now so the next person does not open the app as you.
                </p>
                <button type="submit" className={`${button} bg-slate-900 focus-visible:ring-slate-900`}>
                  <LogOut className="h-4 w-4" aria-hidden /> Sign out now
                </button>
              </form>
            ) : null}
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {platform === "ios" ? (
              <ol className="space-y-3 text-sm text-slate-800">
                <li className="flex gap-3">
                  <Share className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
                  <span>
                    Open this page in <b>Safari</b>, then tap the <b>Share</b> button (the square with an arrow, at the bottom or top of the screen).
                  </span>
                </li>
                <li className="flex gap-3">
                  <SquarePlus className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
                  <span>
                    Scroll down and tap <b>Add to Home Screen</b>, then tap <b>Add</b>.
                  </span>
                </li>
                <li className="flex gap-3">
                  <MonitorSmartphone className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
                  <span>
                    Open <b>{app.shortName}</b> from your Home Screen and sign in with your own login.
                  </span>
                </li>
                <li className="text-xs text-slate-500">Alerts on iPhone and iPad need iOS 16.4 or later, and the app on the Home Screen.</li>
              </ol>
            ) : platform === "mac-safari" ? (
              <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-800">
                <li>
                  In the menu bar choose <b>File</b>, then <b>Add to Dock</b>.
                </li>
                <li>
                  Confirm the name <b>{app.name}</b> and click <b>Add</b>.
                </li>
                <li>Open it from the Dock and sign in with your own login.</li>
              </ol>
            ) : prompt ? (
              <button type="button" onClick={install} className={button} style={{ background: app.themeColor }}>
                <Download className="h-5 w-5" aria-hidden /> Install {app.shortName}
              </button>
            ) : (
              <p className="text-sm text-slate-700">
                {platform === null
                  ? "Checking your device…"
                  : "The Install button appears here when your browser is ready (Chrome or Edge on Android, Windows or Mac). If you do not see it, open the browser menu and choose Install app."}
              </p>
            )}
            {isAdminSession ? (
              <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                You are signed in as an admin. If you install here on a shared PC, sign out afterwards so the app does not open as you. To put the app on a
                staff member&apos;s own phone, send them an install link from Settings, Apps.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}
