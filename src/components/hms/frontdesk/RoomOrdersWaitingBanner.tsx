"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlarmClock } from "lucide-react";
import { useClientNow } from "@/hooks/useClientNow";
import { openFor } from "@/lib/hms/shifts/open-for";
import { ROOM_ORDER_WAIT_ALERT_MINUTES, type WaitingRoomOrder } from "@/lib/hms/room-orders/staff-shared";

const POLL_MS = 30_000;

/**
 * On the front desk: orders guests placed from their room that the outlet hasn't accepted for
 * 5 minutes or more, so someone can chase the restaurant or call the room (room service plan, RS-6).
 * Shows nothing when no order is waiting that long.
 */
export function RoomOrdersWaitingBanner({ slug }: { slug: string }) {
  const [orders, setOrders] = useState<WaitingRoomOrder[]>([]);
  const [now] = useClientNow(15_000);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hotel/frontdesk/room-orders/waiting?slug=${encodeURIComponent(slug)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { orders?: WaitingRoomOrder[] };
      setOrders(data.orders ?? []);
    } catch {
      /* Try again on the next poll. */
    }
  }, [slug]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  if (orders.length === 0) return null;

  return (
    <section role="alert" aria-label="Room orders waiting" className="rounded-2xl border-2 border-rose-500 bg-rose-50 px-4 py-3 text-sm text-rose-950">
      <p className="flex items-center gap-2 font-semibold">
        <AlarmClock className="h-4 w-4 shrink-0 text-rose-700" aria-hidden />
        {/* Counted in orders, not rooms: one room can have several orders waiting. */}
        {orders.length === 1 ? "A food order from a room has" : `${orders.length} food orders from rooms have`} been waiting more than {ROOM_ORDER_WAIT_ALERT_MINUTES} minutes to be accepted
      </p>
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
        {orders.map((o) => (
          <li key={o.id}>
            Room {o.roomCode ?? "?"} · #{o.orderNumber}
            {now !== null ? ` · ${openFor(o.placedAt, now)}` : ""}
          </li>
        ))}
      </ul>
      <Link
        href={`/hms/${slug}/restaurant-bar/orders?tab=rooms`}
        className="mt-2 inline-block font-semibold text-rose-900 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        Open the room orders
      </Link>
    </section>
  );
}
