"use client";

import { useEffect, useState } from "react";
import { Lock, LogOut } from "lucide-react";

const KEY = "xyvoo-hms-app";

export type LockApps = Record<string, { name: string; shortName: string; themeColor: string; backgroundColor: string; iconSrc: string }>;

/** The installed app's own window is the only place the lock applies: a browser tab is never locked. */
function inInstalledApp() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * Department lock inside an installed app. The app says which department it is for (?app= on its
 * start page, kept for the life of the window). If the signed-in login belongs to another
 * department, a clear "this app is for X" screen covers the page. Admins and owners see the whole
 * hotel as usual. This is clarity and branding: the server's section checks stay the real enforcement.
 */
export function AppDepartmentLock({
  apps,
  userAppId,
  userAppIds,
  allDepartments,
  children,
}: {
  apps: LockApps;
  userAppId: string | null;
  /** Every app the login may open: its own and those of departments it also handles. */
  userAppIds: string[];
  allDepartments: boolean;
  children: React.ReactNode;
}) {
  const [appId, setAppId] = useState<string | null>(null);

  useEffect(() => {
    if (!inInstalledApp()) return;
    try {
      const fromUrl = new URLSearchParams(window.location.search).get("app");
      if (fromUrl && apps[fromUrl] && new URLSearchParams(window.location.search).get("source")?.startsWith("pwa")) sessionStorage.setItem(KEY, fromUrl);
      const stored = sessionStorage.getItem(KEY);
      setAppId(stored && apps[stored] ? stored : null);
    } catch {
      setAppId(null);
    }
  }, [apps]);

  const locked = appId !== null && !allDepartments && userAppId !== null && appId !== userAppId && !userAppIds.includes(appId);
  const app = appId ? apps[appId] : null;
  const own = userAppId ? apps[userAppId] : null;

  return (
    <>
      {children}
      {locked && app ? (
        <div role="alertdialog" aria-modal="true" aria-labelledby="app-lock-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4" style={{ background: app.backgroundColor }}>
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-lg">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={app.iconSrc} alt="" width={72} height={72} className="mx-auto h-[72px] w-[72px] rounded-2xl" />
            <h1 id="app-lock-title" className="mt-4 flex items-center justify-center gap-2 text-xl font-bold text-slate-900">
              <Lock className="h-5 w-5" aria-hidden /> This app is for {app.shortName}
            </h1>
            <p className="mt-2 text-sm text-slate-700">
              You are signed in as someone from another department, so {app.name} cannot show you your pages.
              {own ? ` Use ${own.name} instead (ask your manager for its install link), or sign in as someone from ${app.shortName}.` : " Ask your manager which app is yours."}
            </p>
            <form method="post" action="/auth/logout" className="mt-5">
              <button type="submit" className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-base font-semibold text-white" style={{ background: app.themeColor }}>
                <LogOut className="h-4 w-4" aria-hidden /> Sign out
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
