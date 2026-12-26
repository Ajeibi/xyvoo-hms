"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { startLiveCheck } from "@/lib/hms/live-check";
import { createHotelBrowserClient } from "@/lib/supabase/hotel-browser";
import { subscribeSignedIn } from "@/lib/supabase/subscribe-signed-in";

const INVENTORY_TABLES = [
  "inventory_stock_levels",
  "inventory_stock_movements",
  "inventory_requisitions",
  "inventory_requisition_lines",
  "inventory_transfers",
  "inventory_stock_counts",
] as const;

type ChannelEntry = {
  channel: RealtimeChannel;
  /** Stops the channel from starting if the page closes before the sign-in is ready. */
  stopSubscribe: () => void;
  refCount: number;
  subscribers: Set<() => void>;
  liveListeners: Set<(live: boolean) => void>;
  /** A change has really arrived. "Subscribed" alone doesn't prove it: the database may still send nothing. */
  heard: boolean;
  /** One check for the whole page, however many parts of it listen. */
  stopCheck: () => void;
};

const channelRegistry = new Map<string, ChannelEntry>();

function notifySubscribers(entry: ChannelEntry) {
  for (const cb of entry.subscribers) {
    try {
      cb();
    } catch {
      /* subscriber errors should not break realtime */
    }
  }
}

function setLiveForEntry(entry: ChannelEntry, live: boolean) {
  for (const cb of entry.liveListeners) cb(live);
}

function getOrCreateChannel(tenantId: string, slug: string): ChannelEntry {
  const existing = channelRegistry.get(tenantId);
  if (existing) return existing;

  const supabase = createHotelBrowserClient();
  const entry: ChannelEntry = {
    channel: supabase.channel(`inventory-${tenantId}`),
    stopSubscribe: () => undefined,
    refCount: 0,
    subscribers: new Set(),
    liveListeners: new Set(),
    heard: false,
    stopCheck: () => undefined,
  };
  entry.stopCheck = startLiveCheck(slug, "inventory", () => entry.heard, () => notifySubscribers(entry));

  let channel = entry.channel;
  for (const table of INVENTORY_TABLES) {
    channel = channel.on(
      "postgres_changes",
      { event: "*", schema: "hotel", table, filter: `tenant_id=eq.${tenantId}` },
      () => {
        entry.heard = true;
        notifySubscribers(entry);
      },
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
  entry.stopCheck();

  const supabase = createHotelBrowserClient();
  void supabase.removeChannel(entry.channel);
  channelRegistry.delete(tenantId);
}

/**
 * Inventory & Store realtime — subscribes only to inventory_* tables. The server is also asked now and then whether
 * anything changed, so a missed update never leaves an old screen up.
 */
export function useInventoryRealtime(tenantId: string | null, onEvent?: () => void, enabled = true) {
  const { slug } = useParams<{ slug: string }>();
  const [live, setLive] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled || !tenantId || !slug) return;

    const entry = getOrCreateChannel(tenantId, slug);
    entry.refCount += 1;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handler = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        handlerRef.current?.();
      }, 400);
    };

    entry.subscribers.add(handler);
    entry.liveListeners.add(setLive);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      entry.subscribers.delete(handler);
      entry.liveListeners.delete(setLive);
      releaseChannel(tenantId);
    };
  }, [tenantId, slug, enabled]);

  return { live };
}
