"use client";

import { useEffect } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { RC_REFRESH_MS, RC_SNAPSHOT, RC_SNAPSHOT_TTL_MS, sanitizeSnapshot, type ReceptionSnapshot } from "@/lib/hms/pwa/offline/reception-actions";

/**
 * Keeps a saved copy of today's arrivals and departures, the in-house list and the room board on this device,
 * refreshed while the app is open and online. It draws nothing. Only name, room, dates, phone and balance owed
 * are kept (the server never sends more, and the copy is cut down again here before it is stored).
 */
export function ReceptionOfflineSaver({ slug }: { slug: string }) {
  const { manager, state } = useOffline();
  const online = state.online;
  const ready = state.ready;

  useEffect(() => {
    if (!manager || !ready || !online) return;
    let stopped = false;
    const save = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch(`/api/hotel/frontdesk/offline-snapshot?slug=${encodeURIComponent(slug)}`, { cache: "no-store", credentials: "same-origin" });
        if (!res.ok || stopped) return;
        const data = (await res.json()) as { snapshot?: ReceptionSnapshot };
        if (!data.snapshot || stopped) return;
        const snap = sanitizeSnapshot(data.snapshot);
        const lines = [
          `Arrivals today: ${snap.arrivals.length}`,
          `Departures today: ${snap.departures.length}`,
          `In the house: ${snap.inHouse.length}`,
          `Rooms: ${snap.rooms.length}`,
        ];
        await manager.saveSnapshot(RC_SNAPSHOT, snap, { title: "Reception desk", lines }, RC_SNAPSHOT_TTL_MS);
      } catch {
        // Offline or refused: the previous saved copy stays until its time runs out.
      }
    };
    void save();
    const timer = window.setInterval(save, RC_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void save();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [manager, ready, online, slug]);

  return null;
}
