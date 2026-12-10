"use client";

import { useCallback } from "react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { getDeviceId } from "@/lib/hms/pwa/device-info";
import { hmsMutate, type MutateResult, type MutateSpec } from "@/lib/hms/pwa/offline/mutate";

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
        pins: manager?.pins ?? null,
      }),
    [manager, online, slug],
  );
}
