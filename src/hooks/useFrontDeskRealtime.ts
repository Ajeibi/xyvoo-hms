"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { startLiveCheck } from "@/lib/hms/live-check";
import { createHotelBrowserClient } from "@/lib/supabase/hotel-browser";
import { subscribeSignedIn } from "@/lib/supabase/subscribe-signed-in";
import { SCREEN_OPENED_EVENT, screenLocked } from "@/lib/hms/pwa/device-lock";

/**
 * Room blocks, connecting rooms, room notes and incidents are left out: staff sign-ins may not read them, and one
 * refused table silences all the others. The check below notices those changes.
 */
const TABLES = [
  "room_units",
  "reservations",
  "notifications",
  "shift_notes",
  "audit_logs",
  "housekeeping_tasks",
  "folio_transactions",
  "guest_requests",
  "guest_request_notes",
  "guest_request_events",
  "fb_orders",
  "fb_order_items",
  "fb_menu_items",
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
  for (const cb of entry.liveListeners) {
    cb(live);
  }
}

function getOrCreateChannel(tenantId: string, slug: string): ChannelEntry {
  const existing = channelRegistry.get(tenantId);
  if (existing) return existing;

  const supabase = createHotelBrowserClient();
  const entry: ChannelEntry = {
    channel: supabase.channel(`frontdesk-${tenantId}`),
    stopSubscribe: () => undefined,
    refCount: 0,
    subscribers: new Set(),
    liveListeners: new Set(),
    heard: false,
    stopCheck: () => undefined,
  };
  entry.stopCheck = startLiveCheck(slug, "frontdesk", () => entry.heard, () => notifySubscribers(entry));

  let channel = entry.channel;
  for (const table of TABLES) {
    channel = channel.on(
      "postgres_changes",
      { event: "*", schema: "hotel", table, filter: `tenant_id=eq.${tenantId}` },
      (payload) => {
        entry.heard = true;
        if (table === "notifications" && payload.eventType === "INSERT") {
          const row = payload.new as { severity?: string };
          if (row.severity === "critical" && localStorage.getItem("fd-mute-alerts") !== "1") {
            try {
              const audio = new Audio("/sounds/notification.mp3");
              void audio.play().catch(() => undefined);
            } catch {
              /* optional sound file may be missing */
            }
          }
        }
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

export type FrontDeskRealtimeOptions = {
  /** Debounce burst events (ms). Default 800. */
  debounceMs?: number;
  /** Call `router.refresh()` on events. Default true. */
  routerRefresh?: boolean;
};

export function useFrontDeskRealtime(
  tenantId: string | null,
  enabled = true,
  onEvent?: () => void,
  options?: FrontDeskRealtimeOptions,
) {
  const router = useRouter();
  const { slug } = useParams<{ slug: string }>();
  const [live, setLive] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const debounceMs = options?.debounceMs ?? 800;
  const routerRefresh = options?.routerRefresh ?? true;

  useEffect(() => {
    if (!enabled || !tenantId || !slug) return;

    const entry = getOrCreateChannel(tenantId, slug);
    entry.refCount += 1;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Under a lock everything comes back empty: wait. Unlocking refreshes the page; only our own loader is left to run.
    let missed = false;
    const update = () => {
      missed = screenLocked();
      if (missed) return;
      if (routerRefresh) router.refresh();
      onEventRef.current?.();
    };
    const opened = () => {
      if (!missed) return;
      missed = false;
      onEventRef.current?.();
    };
    window.addEventListener(SCREEN_OPENED_EVENT, opened);

    const flush = () => {
      debounceTimer = null;
      update();
    };

    const handler = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flush, debounceMs);
    };

    entry.subscribers.add(handler);
    entry.liveListeners.add(setLive);

    // Some things change with the clock alone (a guest becomes late, a block starts), so reload now and then anyway.
    const poll = window.setInterval(update, 60_000);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      window.clearInterval(poll);
      window.removeEventListener(SCREEN_OPENED_EVENT, opened);
      entry.subscribers.delete(handler);
      entry.liveListeners.delete(setLive);
      releaseChannel(tenantId);
    };
  }, [tenantId, slug, enabled, router, debounceMs, routerRefresh]);

  return { live };
}
