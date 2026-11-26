"use client";

import { useCallback } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import type { InvBuilt } from "@/lib/hms/pwa/offline/inventory-actions";

export type InvRunResult =
  /** The server took it now. */
  | { kind: "sent"; data: Record<string, unknown> }
  /** Saved on this device, to be sent when the connection is back. */
  | { kind: "queued" }
  /** The server answered "this has moved on": the person reads it and decides. */
  | { kind: "conflict"; message: string }
  /** Refused with a plain message (not allowed, too old, missing detail). */
  | { kind: "refused"; message: string };

/**
 * Runs one store action that can wait. Online it is sent at once with the action's own reference, so a send that
 * gets cut off and repeated is never applied twice. Offline, or if the connection fails mid-send, it is saved in
 * the outbox and sent when the connection is back.
 */
export function useInventoryAction(slug: string) {
  const { manager, state } = useOffline();

  return useCallback(
    async (action: InvBuilt): Promise<InvRunResult> => {
      const clientRef = action.clientRef ?? crypto.randomUUID();
      const queue = async (): Promise<InvRunResult> => {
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
        if (res.ok) return { kind: "sent", data };
        const message = typeof data.error === "string" ? data.error : "Try again.";
        if (res.status === 409 || data.code === "conflict") return { kind: "conflict", message };
        // Signed out, locked or a server hiccup: keep it safe on the device rather than losing it.
        if (res.status === 401 || res.status === 423 || res.status === 408 || res.status === 429 || res.status >= 500) return queue();
        return { kind: "refused", message };
      } catch {
        return queue();
      }
    },
    [manager, slug, state.online],
  );
}
