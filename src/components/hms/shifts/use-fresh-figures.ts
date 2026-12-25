"use client";

import { useCallback, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SCREEN_OPENED_EVENT, screenLocked } from "@/lib/hms/pwa/device-lock";
import { SHIFT_CHANGED_EVENT } from "@/components/hms/shifts/ShiftButton";

/** Tells everything on screen that shows drawer money (the shift button, "Cash in my drawer") to load again. */
export function announceMoneyChange() {
  window.dispatchEvent(new Event(SHIFT_CHANGED_EVENT));
}

/**
 * Loads the page's figures again after a change. `updating` stays true until the new figures are on screen,
 * so the old ones can be marked as old instead of passing for the result of what was just done.
 */
export function useFreshFigures(load?: () => void | Promise<void>) {
  const router = useRouter();
  const [updating, start] = useTransition();
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const reload = useCallback(() => {
    start(async () => {
      if (loadRef.current) await loadRef.current();
      // Under a lock it would come back empty; unlocking refreshes the page anyway.
      else if (!screenLocked()) router.refresh();
    });
  }, [router]);
  const refresh = useCallback(() => {
    announceMoneyChange();
    reload();
  }, [reload]);
  return { updating, refresh, reload };
}

/** Runs `fn` when the person comes back to this page from another tab, window or app, at most once every few seconds.
 * Coming back can also lock the screen (idle too long): then it runs once the screen is open again. */
export function useOnReturn(fn: () => void, minGapMs = 10_000) {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  useEffect(() => {
    let last = Date.now();
    let missed = false;
    let timer: number | undefined;
    const run = () => {
      missed = screenLocked();
      if (!missed) fnRef.current();
    };
    const opened = () => {
      if (missed) run();
    };
    const back = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine || Date.now() - last < minGapMs) return;
      last = Date.now();
      // After every other listener, so a lock that starts on the same return is already known.
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 0);
    };
    window.addEventListener("focus", back);
    window.addEventListener("pageshow", back);
    document.addEventListener("visibilitychange", back);
    window.addEventListener(SCREEN_OPENED_EVENT, opened);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(SCREEN_OPENED_EVENT, opened);
      window.removeEventListener("focus", back);
      window.removeEventListener("pageshow", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [minGapMs]);
}
