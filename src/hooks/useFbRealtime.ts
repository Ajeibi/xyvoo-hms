"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { startBackupCheck } from "@/lib/hms/backup-check";
import { createHotelBrowserClient } from "@/lib/supabase/hotel-browser";
import { subscribeSignedIn } from "@/lib/supabase/subscribe-signed-in";

const FB_TABLES = ["fb_orders", "fb_order_items", "fb_menu_items", "fb_tables"] as const;

type FbTable = (typeof FB_TABLES)[number];

/** How often to ask for orders anyway, in case live updates never arrive. */
const DATA_CHECK_MS = 10_000;
/** Once a live update has arrived, the checks are only a safety net. */
const PROVEN_LIVE_CHECK_MS = 30_000;

type ChannelEntry = {
  channel: RealtimeChannel;
  /** Stops the channel from starting if the page closes before the sign-in is ready. */
  stopSubscribe: () => void;
  refCount: number;
  subscribers: Set<(table: FbTable) => void>;
  liveListeners: Set<(live: boolean) => void>;
  /** A change has really arrived. "Subscribed" alone doesn't prove it: the database may still send nothing. */
  heard: boolean;
};

const channelRegistry = new Map<string, ChannelEntry>();

function notifySubscribers(entry: ChannelEntry, table: FbTable) {
  entry.heard = true;
  for (const cb of entry.subscribers) {
    try {
      cb(table);
    } catch {
      /* subscriber errors should not break realtime */
    }
  }
}

function setLiveForEntry(entry: ChannelEntry, live: boolean) {
  for (const cb of entry.liveListeners) {
    cb(live);
  }
}

function getOrCreateChannel(tenantId: string): ChannelEntry {
  const existing = channelRegistry.get(tenantId);
  if (existing) return existing;

  const supabase = createHotelBrowserClient();
  const entry: ChannelEntry = {
    channel: supabase.channel(`fb-${tenantId}`),
    stopSubscribe: () => undefined,
    refCount: 0,
    subscribers: new Set(),
    liveListeners: new Set(),
    heard: false,
  };

  let channel = entry.channel;
  for (const table of FB_TABLES) {
    channel = channel.on(
      "postgres_changes",
      { event: "*", schema: "hotel", table, filter: `tenant_id=eq.${tenantId}` },
      () => notifySubscribers(entry, table),
    );
  }
  entry.channel = channel;

  entry.stopSubscribe = subscribeSignedIn(supabase, channel, (status) => {
    if (status !== "SUBSCRIBED") entry.heard = false;
    setLiveForEntry(entry, status === "SUBSCRIBED");
  });

  channelRegistry.set(tenantId, entry);
  return entry;
}

function releaseChannel(tenantId: string) {
  const entry = channelRegistry.get(tenantId);
  if (!entry) return;

  entry.refCount -= 1;
  if (entry.refCount > 0) return;
  entry.stopSubscribe();

  const supabase = createHotelBrowserClient();
  void supabase.removeChannel(entry.channel);
  channelRegistry.delete(tenantId);
}

export type FbRealtimeHandlers = {
  /** Orders, line items, or table status changed. */
  onDataChange?: () => unknown;
  /** Menu availability changed (e.g. 86). */
  onMenuChange?: () => unknown;
};

export type FbRealtimeOptions = {
  /** How often to run `onDataChange` without a live update. 0 = never. */
  dataCheckMs?: number;
  /** The same for `onMenuChange`. Off unless asked for: it would undo half-typed changes on the setup screens. */
  menuCheckMs?: number;
};

/**
 * F&B / Kitchen realtime — subscribes only to fb_* tables (not the full front-desk bus).
 * No router refresh. A backup check runs the handlers now and then as well, so a missed update never leaves an old
 * screen up. Return the loader's promise from a handler, so the next check waits for it.
 */
export function useFbRealtime(
  tenantId: string | null,
  onEvent?: (() => unknown) | FbRealtimeHandlers,
  enabled = true,
  { dataCheckMs = DATA_CHECK_MS, menuCheckMs = 0 }: FbRealtimeOptions = {},
) {
  const [live, setLive] = useState(false);
  const handlersRef = useRef<FbRealtimeHandlers>({});
  if (typeof onEvent === "function") {
    handlersRef.current = { onDataChange: onEvent };
  } else if (onEvent) {
    handlersRef.current = onEvent;
  } else {
    handlersRef.current = {};
  }

  useEffect(() => {
    if (!enabled || !tenantId) return;

    const entry = getOrCreateChannel(tenantId);
    entry.refCount += 1;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const pending = { data: false, menu: false };

    const flush = () => {
      debounceTimer = null;
      const { onDataChange, onMenuChange } = handlersRef.current;
      if (pending.menu) onMenuChange?.();
      if (pending.data) onDataChange?.();
      pending.data = false;
      pending.menu = false;
    };

    const handler = (table: FbTable) => {
      if (table === "fb_menu_items") pending.menu = true;
      else pending.data = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flush, 400);
    };

    entry.subscribers.add(handler);
    entry.liveListeners.add(setLive);

    const wait = (ms: number) => () => (entry.heard ? Math.max(ms, PROVEN_LIVE_CHECK_MS) : ms);
    const stops = [
      dataCheckMs && handlersRef.current.onDataChange
        ? startBackupCheck(() => handlersRef.current.onDataChange?.(), wait(dataCheckMs))
        : null,
      menuCheckMs && handlersRef.current.onMenuChange
        ? startBackupCheck(() => handlersRef.current.onMenuChange?.(), wait(menuCheckMs))
        : null,
    ];

    return () => {
      for (const stop of stops) stop?.();
      if (debounceTimer) clearTimeout(debounceTimer);
      entry.subscribers.delete(handler);
      entry.liveListeners.delete(setLive);
      releaseChannel(tenantId);
    };
  }, [tenantId, enabled, dataCheckMs, menuCheckMs]);

  return { live };
}
