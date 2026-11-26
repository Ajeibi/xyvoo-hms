"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import {
  INV_SHEET_TTL_MS,
  INV_SHEETS_INDEX,
  INV_SNAPSHOT,
  invSheetKey,
  type InvSnapshotData,
  type LocalSheet,
} from "@/lib/hms/pwa/offline/inventory-actions";

/**
 * The count sheets kept on this device: opened for counting (or started offline) and not yet taken by the server.
 * Each is saved in the local store as you type, so a reload or a lost signal loses nothing. They are wiped with
 * everything else on sign-out (and expire after 48 hours).
 */
export function useLocalSheets() {
  const { manager, state } = useOffline();
  const [sheets, setSheets] = useState<LocalSheet[]>([]);
  const [saved, setSaved] = useState<{ data: InvSnapshotData; fetchedAt: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const dirty = useRef(new Set<string>());
  const timer = useRef<number | null>(null);
  const latest = useRef<LocalSheet[]>([]);
  latest.current = sheets;

  useEffect(() => {
    if (!manager || !state.ready) return;
    let cancelled = false;
    void (async () => {
      const index = await manager.getSnapshot(INV_SHEETS_INDEX);
      const refs = ((index?.data as { refs?: string[] } | undefined)?.refs ?? []).filter((r) => typeof r === "string");
      const found: LocalSheet[] = [];
      for (const ref of refs) {
        const snap = await manager.getSnapshot(invSheetKey(ref));
        if (snap?.data) found.push(snap.data as LocalSheet);
      }
      const data = await manager.getSnapshot(INV_SNAPSHOT);
      if (cancelled) return;
      setSheets(found);
      setSaved(data?.data ? { data: data.data as InvSnapshotData, fetchedAt: data.fetchedAt } : null);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [manager, state.ready]);

  const flush = useCallback(async () => {
    if (!manager) return;
    const refs = latest.current.map((s) => s.ref);
    for (const ref of [...dirty.current]) {
      dirty.current.delete(ref);
      const sheet = latest.current.find((s) => s.ref === ref);
      if (sheet) {
        await manager.saveSnapshot(invSheetKey(ref), sheet, { title: "Count sheet", lines: [`${sheet.locationName}`] }, INV_SHEET_TTL_MS);
      } else {
        // Gone: let the saved copy expire at once.
        await manager.saveSnapshot(invSheetKey(ref), null, { title: "", lines: [] }, 1);
      }
    }
    await manager.saveSnapshot(INV_SHEETS_INDEX, { refs }, { title: "Count sheets", lines: [`${refs.length} on this device`] }, INV_SHEET_TTL_MS);
  }, [manager]);

  const schedule = useCallback(
    (ref: string) => {
      dirty.current.add(ref);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 400);
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      void flush();
    },
    [flush],
  );

  const update = useCallback(
    (ref: string, change: (s: LocalSheet) => LocalSheet) => {
      setSheets((prev) => prev.map((s) => (s.ref === ref ? change(s) : s)));
      schedule(ref);
    },
    [schedule],
  );
  const add = useCallback(
    (sheet: LocalSheet) => {
      setSheets((prev) => [sheet, ...prev]);
      schedule(sheet.ref);
    },
    [schedule],
  );
  const remove = useCallback(
    (ref: string) => {
      setSheets((prev) => prev.filter((s) => s.ref !== ref));
      schedule(ref);
    },
    [schedule],
  );

  return { sheets, saved, loaded, update, add, remove };
}
