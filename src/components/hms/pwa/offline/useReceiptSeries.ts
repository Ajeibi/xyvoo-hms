"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getDeviceId } from "@/lib/hms/pwa/device-info";
import { addBlock, numbersLeft, readSeries, seriesKey, SERIES_LOW_WATER, takeNumbers, type SeriesState } from "@/lib/hms/pwa/offline/receipt-series";

/**
 * This device's offline receipt numbers (offline plan OF-6). While online it keeps a block in hand, asking the
 * server for more when it runs low. Offline, `take()` hands out the next number (RC-D07-0045) and keeps the
 * state in this device's storage, so a number is never handed out twice, even after a reload.
 */
export function useReceiptSeries(slug: string, online: boolean) {
  const [left, setLeft] = useState(0);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const asking = useRef(false);

  const read = useCallback((): { key: string; deviceId: string; state: SeriesState | null } | null => {
    if (typeof window === "undefined") return null;
    const deviceId = getDeviceId();
    if (!deviceId) return null;
    const key = seriesKey(slug, deviceId);
    return { key, deviceId, state: readSeries(window.localStorage.getItem(key)) };
  }, [slug]);

  const show = useCallback((s: SeriesState | null) => {
    setLeft(numbersLeft(s));
    setDeviceCode(s?.deviceCode ?? null);
  }, []);

  useEffect(() => {
    const now = read();
    if (!now) return;
    show(now.state);
    if (!online || asking.current || numbersLeft(now.state) >= SERIES_LOW_WATER) return;
    asking.current = true;
    void fetch("/api/hotel/apps/receipt-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, deviceId: now.deviceId }),
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { ok?: boolean; deviceId: string; deviceCode: string; prefix: string; start: number; end: number } | null;
        if (!res.ok || !data?.ok) return;
        // Read again: another tab may have taken numbers while this was out.
        const fresh = read();
        if (!fresh) return;
        const next = addBlock(fresh.state, data);
        window.localStorage.setItem(fresh.key, JSON.stringify(next));
        show(next);
      })
      .catch(() => undefined)
      .finally(() => {
        asking.current = false;
      });
  }, [online, read, show, slug]);

  /** The next receipt number, used up at once. Null when the device has none in hand. */
  const take = useCallback((): string | null => {
    const now = read();
    if (!now?.state) return null;
    const got = takeNumbers(now.state, 1);
    if (!got) return null;
    window.localStorage.setItem(now.key, JSON.stringify(got.state));
    show(got.state);
    return got.numbers[0];
  }, [read, show]);

  return { left, deviceCode, take };
}
