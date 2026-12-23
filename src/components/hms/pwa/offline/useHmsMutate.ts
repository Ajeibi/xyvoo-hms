"use client";

import { useCallback } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { getDeviceId } from "@/lib/hms/pwa/device-info";
import { toast } from "@/hooks/use-toast";
import { hmsMutate, MUTATE_TIMEOUT_MS, type MutateResult, type MutateSpec } from "@/lib/hms/pwa/offline/mutate";

/** A slow save is shown as slow, not as a lost connection. */
function showStillSaving() {
  const shown = toast({
    title: "Still saving…",
    description: "The server is slow to answer. Please wait, and don't enter it again.",
    duration: MUTATE_TIMEOUT_MS,
  });
  return (gaveUp: boolean) => {
    shown.dismiss();
    if (gaveUp) toast({ title: "The server took too long to answer", description: "What you entered is kept on this device and sent again by itself. Don't enter it again." });
  };
}

/**
 * The one write path for HMS screens (offline plan OF-3). Online it sends at once; offline, or when the
 * send fails on the way, the action waits in the outbox and its overlay shows on screen as "Not synced yet".
 */
export function useHmsMutate(slug: string) {
  const { manager, state } = useOffline();
  const online = state.online;

  return useCallback(
    (spec: MutateSpec): Promise<MutateResult> =>
      hmsMutate(spec, {
        slug,
        online,
        deviceId: getDeviceId(),
        fetch: (...args) => fetch(...args),
        enqueue: manager ? (input) => manager.enqueue(input) : undefined,
        onSaved: manager ? () => manager.noteChange() : undefined,
        onSlow: showStillSaving,
        pins: manager?.pins ?? null,
      }),
    [manager, online, slug],
  );
}
