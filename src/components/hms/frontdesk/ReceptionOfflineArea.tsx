"use client";

import { useEffect, useRef, useState } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { ReceptionOfflineDesk } from "@/components/hms/frontdesk/ReceptionOfflineDesk";
import { ReceptionOfflineSaver } from "@/components/hms/frontdesk/ReceptionOfflineSaver";
import { OFFLINE_LOCK_MESSAGE } from "@/lib/hms/pwa/offline/reception-actions";

/** Anything that acts: buttons, fields, switches. Links and tabs only read, so they are left alone. */
const ACTING =
  'button, input, select, textarea, label, [role="button"], [role="combobox"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="option"]';
const HEADER_ACTIONS = /check[\s-]*(in|out)|quick actions|new (booking|reservation)/i;
const BLOCKED_EVENTS = ["click", "submit", "keydown", "beforeinput", "change", "dblclick"] as const;

/**
 * Wraps the Reception screens (front desk, reservations, guests). Online it only keeps the saved copy fresh.
 * With no connection:
 *  - every button and field on the page is switched off (dimmed, not-allowed cursor, and a click shows the reason),
 *    so check-in, check-out, room assignment, folio charges, payments, refunds and reservation changes cannot be
 *    started on a stale screen; the page stays readable;
 *  - the Offline desk opens instead: look-ups on the saved copy, and requests and notes that wait on the device.
 * The server is the real guard (those endpoints do not accept queued actions); this makes it visible.
 */
export function ReceptionOfflineArea({ slug, children }: { slug: string; children: React.ReactNode }) {
  const { state } = useOffline();
  const offline = state.ready && !state.online;
  const rootRef = useRef<HTMLDivElement>(null);
  const [toast, setToast] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !offline) return;
    let timer: number | undefined;
    const block = (e: Event) => {
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest("[data-offline-exempt]")) return;
      const control = target.closest(`${ACTING}, header a`);
      if (!control) return;
      // The page header (outside this layout) holds Check In / Check Out / Quick actions: block those too.
      const inHeader = Boolean(control.closest("header")) && HEADER_ACTIONS.test(control.textContent ?? "");
      if (!inHeader && !root.contains(control)) return;
      if (e.type === "keydown") {
        const key = (e as KeyboardEvent).key;
        if (key !== "Enter" && key !== " ") return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      setToast(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setToast(false), 6000);
    };
    for (const type of BLOCKED_EVENTS) document.addEventListener(type, block, true);
    return () => {
      for (const type of BLOCKED_EVENTS) document.removeEventListener(type, block, true);
      window.clearTimeout(timer);
    };
  }, [offline]);

  return (
    <>
      <ReceptionOfflineSaver slug={slug} />
      <style>{`[data-offline-lock] :is(button,input,select,textarea,[role="button"],[role="combobox"],[role="switch"],[role="checkbox"],[role="radio"]):not([data-offline-exempt] *){opacity:.5;cursor:not-allowed}`}</style>
      <div ref={rootRef} className="contents" data-offline-lock={offline ? "on" : undefined} aria-disabled={offline || undefined}>
        {children}
      </div>
      <ReceptionOfflineDesk slug={slug} />
      {offline && toast ? (
        <div role="alert" data-offline-exempt className="fixed bottom-4 left-1/2 z-[80] w-[min(92vw,34rem)] -translate-x-1/2 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950 shadow-lg">
          {OFFLINE_LOCK_MESSAGE}
        </div>
      ) : null}
    </>
  );
}
