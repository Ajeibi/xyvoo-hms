"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlarmClock, AlertTriangle, Check, Clock, Flame, Loader2, Printer } from "lucide-react";
import type { FbKitchenTicket, FbStationRow } from "@/lib/hms/fb-types";
import { filterKitchenTicketsByStation } from "@/lib/hms/kitchen-tickets";
import { useFbRealtime } from "@/hooks/useFbRealtime";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet, SavedCopyBanner } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { useWithPending } from "@/components/hms/pwa/offline/useWithPending";
import {
  KITCHEN_ITEMS,
  KITCHEN_SNAPSHOT,
  KITCHEN_SNAPSHOT_TTL_MS,
  kitchenMoveAction,
  type KitchenMove,
} from "@/lib/hms/pwa/offline/kitchen-actions";
import { useClientNow } from "@/hooks/useClientNow";
import { HmsEmptyState, HmsPageHeader, HmsPill } from "@/components/hms/hms-ui";
import { HmsFilterChips } from "@/components/hms/hms-ui-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { toastError, toastInfo, toastSuccess } from "@/lib/app-toast";
import { DEFAULT_KITCHEN_OVERDUE_MINUTES } from "@/lib/hms/fb-settings";
import { courseLabel } from "@/lib/hms/fb-course-rules";
import { kitchenTicketPrintUrl, openPrint } from "@/lib/hms/fb-print-links";
import {
  formatWaitMinutes,
  hasOpenKitchenItems,
  isKitchenWorkComplete,
  isOrderKitchenOverdue,
  resolveTimingNow,
  ticketAgeStyle,
  ticketWaitMinsFloat,
} from "@/lib/hms/fb-order-timing";

const ACK_SNOOZE_MS = 3 * 60_000;
const CLOCK_MS = 15_000;

type KitchenItemAction = "preparing" | "ready" | "served" | "sold-out";

const KDS_BUTTON =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50";

const ITEM_STATUS_LABEL: Record<string, string> = {
  pending: "Waiting",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
  voided: "Cancelled",
};

const ITEM_STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "blue"> = {
  pending: "slate",
  preparing: "amber",
  ready: "green",
  served: "blue",
  voided: "red",
};

const STATUS_STEP: Record<string, number> = { pending: 0, preparing: 1, ready: 2, served: 3 };

/** How long a dish ignores further taps after one, so a double tap can't also press the next step. */
const TAP_HOLD_MS = 1000;

function busyKey(itemId: string, action: KitchenItemAction) {
  return `${itemId}:${action}`;
}

function ticketStartMs(ticket: FbKitchenTicket) {
  return new Date(ticket.sent_to_kitchen_at ?? ticket.created_at).getTime();
}

function ticketWaitMins(ticket: FbKitchenTicket, now: number) {
  return Math.floor(ticketWaitMinsFloat(ticket.sent_to_kitchen_at, ticket.created_at, now));
}

function formatWait(sentAt: string | null, createdAt: string, now: number) {
  return formatWaitMinutes(sentAt, createdAt, now);
}

function playKitchenBuzz() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = 880;
    gain.gain.value = 0.12;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    window.setTimeout(() => {
      osc.stop();
      void ctx.close();
    }, 180);
  } catch {
    /* Audio not available */
  }
}

const itemKey = (i: { id: string }) => i.id;

export function KitchenKdsClient({
  slug,
  tenantId,
  initial,
  kitchenOverdueMinutes: initialOverdueMinutes = DEFAULT_KITCHEN_OVERDUE_MINUTES,
  observerMode = false,
}: {
  slug: string;
  tenantId: string;
  initial: { tickets: FbKitchenTicket[]; stations: FbStationRow[] };
  kitchenOverdueMinutes?: number;
  observerMode?: boolean;
}) {
  const [station, setStation] = useState("all");
  const [showOlder, setShowOlder] = useState(false);
  const [stations, setStations] = useState<FbStationRow[]>(initial.stations);
  const [serverTickets, setTickets] = useState<FbKitchenTicket[]>(initial.tickets);
  const [overdueMinutes, setOverdueMinutes] = useState(initialOverdueMinutes);
  // Moves just tapped here, shown at once instead of after the server and the board have answered.
  const [tapped, setTapped] = useState<Record<string, KitchenMove>>({});
  const [busyKeys, setBusyKeys] = useState<Set<string>>(new Set());
  const [now, refreshNow] = useClientNow(CLOCK_MS);
  const [overdueAlertOpen, setOverdueAlertOpen] = useState(false);
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [loadedAt, setLoadedAt] = useState(0);
  const lastBuzzAt = useRef(0);
  const { manager, state: offline } = useOffline();
  const runAction = useHmsMutate(slug);
  const isOffline = !offline.online;

  // Boards can come back out of order; only the one asked for last is shown.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const seq = ++loadSeq.current;
    try {
      const res = await fetch(
        `/api/hotel/fb/kitchen/board?slug=${encodeURIComponent(slug)}&station=all`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (res.ok && seq === loadSeq.current) {
        setTickets(data.tickets ?? []);
        setStations(data.stations ?? []);
        setLoadedAt(Date.now());
        if (typeof data.kitchenOverdueMinutes === "number") {
          setOverdueMinutes(data.kitchenOverdueMinutes);
        }
      }
    } catch {
      /* No connection: keep showing what is on the screen. */
    }
  }, [slug]);

  useFbRealtime(tenantId, () => void load());

  // Moves still waiting on this device show on the board as if done, marked "Not synced yet" (OF-4).
  // Served dishes leave it. The board is fetched again after a sync (below), so the server's answer replaces it.
  const serverItems = useMemo(() => serverTickets.flatMap((t) => t.items), [serverTickets]);
  const { rows: shownItems, pendingKeys } = useWithPending(serverItems, {
    collection: KITCHEN_ITEMS,
    key: itemKey,
    refreshOnSync: false,
  });
  const tickets = useMemo(() => {
    const byId = new Map(shownItems.map((i) => [i.id, i]));
    return serverTickets.map((t) => ({
      ...t,
      items: t.items
        .map((i) => {
          const shown = byId.get(i.id) ?? i;
          const move = tapped[i.id];
          const ahead = move && shown.kitchen_status !== "voided" && STATUS_STEP[move] > (STATUS_STEP[shown.kitchen_status] ?? 0);
          return { ...shown, ...(ahead ? { kitchen_status: move } : null), notSent: pendingKeys.has(i.id) };
        })
        .filter((i) => i.kitchen_status !== "served"),
    }));
  }, [serverTickets, shownItems, pendingKeys, tapped]);

  useEffect(() => {
    setLoadedAt(Date.now());
  }, []);

  // Keep a saved copy of the board on the device (with a time to live) for the offline screen.
  useEffect(() => {
    if (!manager || !offline.ready || !offline.online || observerMode) return;
    const lines = serverTickets
      .filter((t) => t.items.length > 0)
      .map((t) => `#${t.order_number} · ${t.table_label} · ${t.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}`);
    void manager.saveSnapshot(
      KITCHEN_SNAPSHOT,
      { slug, tickets: serverTickets, stations, overdueMinutes },
      { title: "Kitchen tickets", lines: lines.length ? lines : ["No open tickets."] },
      KITCHEN_SNAPSHOT_TTL_MS,
    );
  }, [manager, offline.ready, offline.online, serverTickets, stations, overdueMinutes, slug, observerMode]);

  // Coming back online, or a send finishing: fetch the real board so new tickets and other devices' moves appear.
  const wasOnline = useRef(offline.online);
  const wasSyncing = useRef(offline.syncing);
  useEffect(() => {
    const cameBack = offline.online && !wasOnline.current;
    const finishedSync = !offline.syncing && wasSyncing.current && offline.online;
    wasOnline.current = offline.online;
    wasSyncing.current = offline.syncing;
    if (cameBack || finishedSync) void load();
  }, [offline.online, offline.syncing, load]);

  const filtered = useMemo(
    () => filterKitchenTicketsByStation(tickets, station),
    [tickets, station],
  );

  // Tickets with fired work go on the board; orders whose courses are all held wait in "Coming up".
  // Tickets a day old or more were forgotten, so they don't sit on top of tonight's work or keep the alarm going.
  const { sorted, older } = useMemo(() => {
    const all = filtered
      .filter((t) => t.items.length > 0)
      .sort((a, b) => {
        if (a.rush !== b.rush) return a.rush ? -1 : 1;
        return ticketStartMs(a) - ticketStartMs(b);
      });
    return { sorted: all.filter((t) => !t.stale), older: all.filter((t) => t.stale) };
  }, [filtered]);
  const shown = showOlder ? [...sorted, ...older] : sorted;

  const upcoming = useMemo(
    () => (station === "all" ? tickets.filter((t) => !t.stale && t.items.length === 0 && t.held?.length) : []),
    [tickets, station],
  );

  const multiCourse = useMemo(
    () => new Set(filtered.filter((t) => new Set(t.items.map((i) => i.course)).size > 1).map((t) => t.id)),
    [filtered],
  );

  const overdueTickets = useMemo(
    () =>
      sorted.filter((ticket) => {
        const timingNow = resolveTimingNow(
          now,
          ticket.sent_to_kitchen_at,
          ticket.created_at,
        );
        return isOrderKitchenOverdue(
          ticket.sent_to_kitchen_at,
          ticket.created_at,
          timingNow,
          hasOpenKitchenItems(ticket.items),
          ticket.overdue_minutes ?? overdueMinutes,
        );
      }),
    [sorted, now, overdueMinutes],
  );

  const hasOverdue = now !== null && overdueTickets.length > 0;
  const isSnoozed = now !== null && snoozedUntil > now;

  const acknowledgeOverdueAlert = useCallback(() => {
    setSnoozedUntil(Date.now() + ACK_SNOOZE_MS);
    setOverdueAlertOpen(false);
  }, []);

  useEffect(() => {
    if (observerMode) {
      setOverdueAlertOpen(false);
      setSnoozedUntil(0);
      return;
    }
    if (!hasOverdue) {
      setSnoozedUntil(0);
      setOverdueAlertOpen(false);
      return;
    }
    if (isSnoozed) {
      setOverdueAlertOpen(false);
      return;
    }
    setOverdueAlertOpen(true);
    if (Date.now() - lastBuzzAt.current >= 2500) {
      playKitchenBuzz();
      lastBuzzAt.current = Date.now();
    }
  }, [hasOverdue, isSnoozed, overdueTickets, observerMode]);

  useEffect(() => {
    if (observerMode || !hasOverdue || !isSnoozed) return;
    const delay = snoozedUntil - Date.now();
    if (delay <= 0) return;
    const id = window.setTimeout(refreshNow, delay);
    return () => window.clearTimeout(id);
  }, [hasOverdue, isSnoozed, snoozedUntil, observerMode, refreshNow]);

  useEffect(() => {
    if (observerMode || !overdueAlertOpen || !hasOverdue) return;
    const id = window.setInterval(() => {
      playKitchenBuzz();
      lastBuzzAt.current = Date.now();
    }, 3000);
    return () => window.clearInterval(id);
  }, [overdueAlertOpen, hasOverdue, observerMode]);

  const withBusy = async (itemId: string, action: KitchenItemAction, run: () => Promise<void>) => {
    const key = busyKey(itemId, action);
    setBusyKeys((prev) => new Set(prev).add(key));
    try {
      await run();
    } finally {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const updateItem = async (
    itemId: string,
    kitchenStatus: KitchenMove,
    ticket: FbKitchenTicket,
    itemName: string,
  ) => {
    setTapped((prev) => ({ ...prev, [itemId]: kitchenStatus }));
    let reload = true;
    let saved = false;
    await withBusy(itemId, kitchenStatus, async () => {
      const hold = new Promise((done) => window.setTimeout(done, TAP_HOLD_MS));
      const verb = kitchenStatus === "preparing" ? "started" : kitchenStatus;
      const result = await runAction(
        kitchenMoveAction(itemId, kitchenStatus, `#${ticket.order_number} ${itemName}: ${verb}`),
      );
      if (result.kind === "queued") {
        toastSuccess("Kept on this device", "It will be sent when the connection is back.");
        reload = false;
      }
      if (result.kind === "saved" && result.outcome === "adjusted" && result.message) {
        toastInfo("Dropped", result.message);
      } else if (result.kind === "refused") {
        toastError("Update failed", result.message);
      } else {
        saved = result.kind === "saved";
        await hold;
      }
    });
    // The dish is saved, so its buttons are free again while the board catches up.
    if (saved) {
      setTickets((prev) =>
        prev.map((t) => ({
          ...t,
          items: t.items.map((i) => (i.id === itemId ? { ...i, kitchen_status: kitchenStatus } : i)),
        })),
      );
    }
    setTapped((prev) => {
      if (prev[itemId] !== kitchenStatus) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    if (reload) await load();
  };

  const markSoldOut = async (orderItemId: string, menuItemId: string | null, itemName: string) => {
    if (!menuItemId || isOffline) return;
    await withBusy(orderItemId, "sold-out", async () => {
      const res = await fetch(`/api/hotel/fb/menu-items/${menuItemId}/eighty-six`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      if (!res.ok) {
        const data = await res.json();
        toastError("Could not mark sold out", data.error ?? "Try again.");
        return;
      }
      toastSuccess("Marked sold out", `${itemName} is hidden from POS until back in stock.`);
      await load();
    });
  };

  return (
    <div className="w-full space-y-4 px-4 py-6 sm:px-6">
      <HmsPageHeader
        eyebrow="Kitchen"
        meaning="food"
        title="Live orders"
        description={
          <>
            Oldest tickets first, with rush orders at the top. Cards turn from green to amber to red as
            they near the cook-time target ({overdueMinutes} minutes unless a category has its own, set in
            Kitchen settings).
          </>
        }
        actions={
          hasOverdue ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1.5 text-sm font-semibold text-rose-800 ring-1 ring-rose-200">
              <AlarmClock className="h-4 w-4" aria-hidden />
              {overdueTickets.length} overdue
            </span>
          ) : null
        }
      />

      {isOffline ? (
        <div className="space-y-2">
          <SavedCopyBanner fetchedAt={loadedAt || Date.now()} />
          <div
            role="alert"
            className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-900"
          >
            Waiting for connection. New tickets from the till and other devices cannot arrive, so this list
            may be missing orders. You can still mark dishes started, ready or served: they are kept on this
            device and sent when the connection is back.
          </div>
        </div>
      ) : null}

      {!observerMode ? (
      <AlertDialog
        open={overdueAlertOpen}
        onOpenChange={(open) => {
          if (open) setOverdueAlertOpen(true);
          else acknowledgeOverdueAlert();
        }}
      >
        <AlertDialogContent className="border-red-300">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-700">
              <AlertTriangle className="h-5 w-5" aria-hidden />
              Orders waiting over {overdueMinutes} minutes
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-left text-sm text-slate-700">
                <p>These tickets still have items not marked ready:</p>
                <ul className="max-h-48 space-y-2 overflow-y-auto">
                  {overdueTickets.map((ticket) => (
                    <li
                      key={ticket.id}
                      className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-slate-900"
                    >
                      <span className="font-semibold">#{ticket.order_number}</span>
                      <span className="text-slate-600"> · {ticket.table_label}</span>
                      <span className="ml-2 font-bold text-red-700 tabular-nums">
                        {formatWait(
                          ticket.sent_to_kitchen_at,
                          ticket.created_at,
                          resolveTimingNow(now, ticket.sent_to_kitchen_at, ticket.created_at),
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-sm text-slate-600">
                  Acknowledging snoozes this alert for 3 minutes. It will return if tickets are
                  still open.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={acknowledgeOverdueAlert}>Acknowledge</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      ) : null}

      {stations.length > 0 ? (
        <HmsFilterChips
          label="Station"
          meaning="food"
          value={station}
          onChange={setStation}
          options={[
            { value: "all", label: "All", count: tickets.filter((t) => !t.stale && t.items.length > 0).length },
            ...stations.map((s) => ({
              value: s.code,
              label: s.name,
              count: filterKitchenTicketsByStation(tickets, s.code).filter((t) => !t.stale).length,
            })),
          ]}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {shown.length === 0 ? (
          <div className="col-span-full">
            <HmsEmptyState
              art="basket"
              meaning="food"
              title={isOffline ? "No tickets in the saved copy" : "No open tickets"}
              description={
                isOffline
                  ? "There may be new orders you cannot see until the connection is back."
                  : "New orders appear here as soon as they're sent from the POS."
              }
            />
          </div>
        ) : (
          shown.map((ticket) => {
            const kitchenDone = isKitchenWorkComplete(ticket.items);
            const timingNow = resolveTimingNow(
              now,
              ticket.sent_to_kitchen_at,
              ticket.created_at,
            );
            const waitLabel = formatWait(ticket.sent_to_kitchen_at, ticket.created_at, timingNow);
            const ticketThreshold = ticket.overdue_minutes ?? overdueMinutes;
            const ticketOverdue = isOrderKitchenOverdue(
              ticket.sent_to_kitchen_at,
              ticket.created_at,
              timingNow,
              hasOpenKitchenItems(ticket.items),
              ticketThreshold,
            );

            return (
            <div
              key={ticket.id}
              style={ticketAgeStyle(ticket.sent_to_kitchen_at, ticket.created_at, timingNow, {
                kitchenComplete: kitchenDone,
                overdueMinutes: ticketThreshold,
              })}
              className={cn(
                "rounded-2xl border-2 p-4 shadow-sm transition-[background-color,border-color] duration-500",
                ticket.rush && "ring-2 ring-rose-500 ring-offset-2",
              )}
            >
              <div className="flex items-start justify-between gap-2 text-slate-900">
                <div>
                  <p className="flex items-center gap-1.5 font-heading text-xl font-bold">
                    #{ticket.order_number}
                    <button
                      type="button"
                      onClick={() => openPrint(kitchenTicketPrintUrl(slug, ticket.id))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      aria-label={`Print ticket #${ticket.order_number}`}
                    >
                      <Printer className="h-4 w-4" aria-hidden />
                    </button>
                  </p>
                  <p className="text-sm font-medium text-slate-700">{ticket.table_label}</p>
                </div>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-bold tabular-nums",
                    kitchenDone
                      ? "bg-emerald-700 text-white"
                      : ticketOverdue
                        ? "bg-rose-700 text-white"
                        : "bg-white/90 text-slate-800 ring-1 ring-slate-200",
                  )}
                >
                  {kitchenDone ? <Check className="h-4 w-4" aria-hidden /> : <Clock className="h-4 w-4" aria-hidden />}
                  {kitchenDone ? `Ready · ${waitLabel}` : waitLabel}
                </span>
              </div>
              {ticket.rush || ticketOverdue ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ticket.rush ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-800 ring-1 ring-rose-200">
                      <Flame className="h-3.5 w-3.5" aria-hidden />
                      Rush
                    </span>
                  ) : null}
                  {ticketOverdue ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-800 ring-1 ring-rose-200">
                      <AlarmClock className="h-3.5 w-3.5" aria-hidden />
                      Overdue, check this ticket
                    </span>
                  ) : null}
                </div>
              ) : null}
              <ul className="mt-3 space-y-2">
                {ticket.items.map((item, index) => {
                  const preparingLoading = busyKeys.has(busyKey(item.id, "preparing"));
                  const readyLoading = busyKeys.has(busyKey(item.id, "ready"));
                  const soldOutLoading = busyKeys.has(busyKey(item.id, "sold-out"));
                  const servedLoading = busyKeys.has(busyKey(item.id, "served"));
                  const itemBusy = preparingLoading || readyLoading || servedLoading || soldOutLoading;
                  const showCourse =
                    (multiCourse.has(ticket.id) || ticket.held.length > 0) &&
                    (index === 0 || ticket.items[index - 1].course !== item.course);

                  return (
                  <li
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-white p-3 text-slate-900"
                  >
                    {showCourse ? (
                      <p className="-mt-1 mb-1 text-xs font-bold uppercase tracking-wide text-orange-800">
                        {courseLabel(item.course)}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-base font-semibold">
                        {item.quantity}× {item.name}
                        {item.seat ? <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-bold text-slate-700">Seat {item.seat}</span> : null}
                      </p>
                      <span className="inline-flex items-center">
                        <HmsPill tone={ITEM_STATUS_TONE[item.kitchen_status] ?? "slate"}>
                          {ITEM_STATUS_LABEL[item.kitchen_status] ?? item.kitchen_status}
                        </HmsPill>
                        {(item as { notSent?: boolean }).notSent ? <NotSentYet /> : null}
                      </span>
                    </div>
                    {item.modifiers?.length ? (
                      <ul className="mt-1 space-y-0.5 text-base font-medium text-slate-900">
                        {item.modifiers.map((m) => (
                          <li key={m} className="flex gap-1.5">
                            <span aria-hidden className="text-orange-600">
                              ›
                            </span>
                            {m}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {item.notes ? (
                      <p className="mt-1.5 rounded-lg bg-amber-100 px-2.5 py-1.5 text-base font-semibold text-amber-950 ring-1 ring-amber-300">
                        Note: {item.notes}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {/* Stays in place once started, so Ready never slides under a second tap. */}
                      {item.kitchen_status === "pending" || item.kitchen_status === "preparing" ? (
                        <button
                          type="button"
                          disabled={itemBusy || item.kitchen_status === "preparing"}
                          onClick={() => void updateItem(item.id, "preparing", ticket, item.name)}
                          className={cn(KDS_BUTTON, "min-w-32 border border-orange-300 bg-orange-50 text-orange-900 hover:bg-orange-100")}
                        >
                          {preparingLoading ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                          ) : null}
                          Preparing
                        </button>
                      ) : null}
                      {item.kitchen_status !== "ready" ? (
                        <button
                          type="button"
                          disabled={itemBusy}
                          onClick={() => void updateItem(item.id, "ready", ticket, item.name)}
                          className={cn(KDS_BUTTON, "bg-emerald-700 text-white hover:bg-emerald-800")}
                        >
                          {readyLoading ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                          ) : (
                            <Check className="h-4 w-4" aria-hidden />
                          )}
                          Ready
                        </button>
                      ) : null}
                      {item.kitchen_status === "ready" ? (
                        <button
                          type="button"
                          disabled={itemBusy}
                          onClick={() => void updateItem(item.id, "served", ticket, item.name)}
                          className={cn(KDS_BUTTON, "border border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100")}
                        >
                          {servedLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                          Served
                        </button>
                      ) : null}
                      {item.menu_item_id &&
                      item.kitchen_status !== "ready" &&
                      item.kitchen_status !== "served" &&
                      item.kitchen_status !== "voided" ? (
                        <button
                          type="button"
                          disabled={itemBusy || isOffline}
                          title={isOffline ? "Needs a connection." : "Mark this dish sold out. It will be greyed out on the POS."}
                          onClick={() => void markSoldOut(item.id, item.menu_item_id, item.name)}
                          className={cn(KDS_BUTTON, "text-red-700 hover:bg-red-50")}
                        >
                          {soldOutLoading ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                          ) : null}
                          Sold out
                        </button>
                      ) : null}
                    </div>
                  </li>
                  );
                })}
              </ul>
              {ticket.held.length ? (
                <p className="mt-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-sm text-slate-700 ring-1 ring-slate-200">
                  <span className="font-semibold text-slate-900">Coming next, held: </span>
                  {ticket.held.map((h) => `${h.label} (${h.count})`).join(", ")}
                </p>
              ) : null}
            </div>
            );
          })
        )}
      </div>

      {older.length ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
          <p className="min-w-0 flex-1 text-sm text-slate-700">
            <span className="font-semibold text-slate-900">
              {older.length} older {older.length === 1 ? "ticket" : "tickets"}
            </span>{" "}
            sent more than a day ago and never finished. Mark the dishes ready and served, or ask the till to cancel the order.
          </p>
          <button
            type="button"
            aria-expanded={showOlder}
            onClick={() => setShowOlder((v) => !v)}
            className={cn(KDS_BUTTON, "bg-white text-slate-800 hover:bg-slate-100")}
          >
            {showOlder ? "Hide older tickets" : "Show older tickets"}
          </button>
        </div>
      ) : null}

      {upcoming.length ? (
        <section aria-labelledby="kds-upcoming-title" className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4">
          <h2 id="kds-upcoming-title" className="font-heading text-base font-semibold text-slate-900">
            Coming up
          </h2>
          <p className="text-sm text-slate-600">
            Courses front of house is holding. They appear above when fired.
          </p>
          <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {upcoming.map((ticket) => (
              <li key={ticket.id} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800">
                <span className="font-semibold text-slate-900">#{ticket.order_number}</span>
                <span className="text-slate-600"> · {ticket.table_label}</span>
                <span className="block">
                  {ticket.held.map((h) => `${h.label} (${h.count})`).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
