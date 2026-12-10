"use client";

import { useCallback } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import type { ReceptionBuilt } from "@/lib/hms/pwa/offline/reception-actions";

export type ReceptionRunResult =
  /** The server took it now. */
  | { kind: "sent"; message?: string }
  /** Saved on this device, to be sent when the connection is back. */
  | { kind: "queued" }
  /** The booking or room has moved on: a person reads it and decides. */
  | { kind: "conflict"; message: string }
  /** Refused with a plain message. */
  | { kind: "refused"; message: string };

/**
 * Runs one request or note. Online it is sent at once with its own reference (a send that gets cut off and
 * repeated is never applied twice). Offline, or if the connection fails mid-send, it is saved in the outbox and
 * sent when the connection is back. Used by the offline desk: requests, notes, payments, check-in, check-out, rooms.
 */
export function useReceptionAction(slug: string) {
  const { manager, state } = useOffline();

  return useCallback(
    async (action: ReceptionBuilt): Promise<ReceptionRunResult> => {
      const clientRef = action.clientRef ?? crypto.randomUUID();
      const queue = async (): Promise<ReceptionRunResult> => {
        if (!manager) return { kind: "refused", message: "There is no connection and this browser window can't save it for later." };
        try {
          await manager.enqueue({ ...action, clientRef });
          return { kind: "queued" };
        } catch (e) {
          return { kind: "refused", message: e instanceof Error ? e.message : "Could not save this on the device." };
        }
      };

      if (!state.online) return queue();
      try {
        const res = await fetch(action.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...action.payload, slug, clientRef }),
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        // A clash settled by the server (no room, overbooked, owed after check-out) comes back with its words.
        if (res.ok) return { kind: "sent", message: typeof data.message === "string" ? data.message : undefined };
        const message = typeof data.error === "string" ? data.error : "Try again.";
        if (res.status === 409 || data.code === "conflict") return { kind: "conflict", message };
        if (res.status === 401 || res.status === 423 || res.status === 408 || res.status === 429 || res.status >= 500) return queue();
        return { kind: "refused", message };
      } catch {
        return queue();
      }
    },
    [manager, slug, state.online],
  );
}
