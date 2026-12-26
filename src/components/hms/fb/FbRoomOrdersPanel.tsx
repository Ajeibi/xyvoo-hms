"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlarmClock, BedDouble, Check, Loader2, Phone, X } from "lucide-react";
import type { FbRoleCapabilities } from "@/lib/hms/fb-rbac";
import { resolveOutletPayment } from "@/lib/hms/fb-payment-rules";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import {
  minutesSince,
  paymentLabel,
  ROOM_ORDER_DECLINE_REASONS,
  ROOM_ORDER_QUEUE_POLL_MS,
  type RoomOrderCard,
  roomOrderWaitingTooLong,
} from "@/lib/hms/room-orders/staff-shared";
import { useFbRealtime } from "@/hooks/useFbRealtime";
import { useClientNow } from "@/hooks/useClientNow";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ManagerPinField, ReasonPicker } from "@/components/hms/fb/FbReasonFields";
import { HmsAlert, HmsEmptyState, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { cn } from "@/lib/utils";
import { openFor } from "@/lib/hms/shifts/open-for";

/** A short two-tone chime for a new order from a room. */
function playRoomOrderChime() {
  try {
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = 0.12;
    gain.connect(ctx.destination);
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.connect(gain);
      osc.start(ctx.currentTime + i * 0.18);
      osc.stop(ctx.currentTime + i * 0.18 + 0.16);
    });
    window.setTimeout(() => void ctx.close(), 600);
  } catch {
    /* Audio not available */
  }
}

function clockTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * Restaurant & Bar → Orders → "From rooms" (docs/HMS_ROOM_SERVICE_PLAN.md, RS-6/RS-7): orders
 * guests placed from their room. Accept sends to the kitchen; Decline tells the guest why;
 * Delivered serves and settles the way the guest chose. Kept mounted while hidden so the tab's
 * count and the chime work from the other tab too.
 */
export function FbRoomOrdersPanel({
  slug,
  tenantId,
  currency,
  hidden,
  onWaitingCount,
}: {
  slug: string;
  tenantId: string;
  currency: string;
  hidden: boolean;
  onWaitingCount: (count: number, late: number) => void;
}) {
  const [cards, setCards] = useState<RoomOrderCard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [capabilities, setCapabilities] = useState<FbRoleCapabilities | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now] = useClientNow(15_000);
  const seen = useRef<Set<string> | null>(null);

  const [declineTarget, setDeclineTarget] = useState<RoomOrderCard | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [declinePin, setDeclinePin] = useState("");
  const [declineNeedsPin, setDeclineNeedsPin] = useState(false);
  const [declineError, setDeclineError] = useState<string | null>(null);

  const [deliverTarget, setDeliverTarget] = useState<RoomOrderCard | null>(null);
  const [settle, setSettle] = useState<"room" | "cash" | "pos">("cash");
  const [cashReceived, setCashReceived] = useState("");
  const [deliverError, setDeliverError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hotel/fb/room-orders?slug=${encodeURIComponent(slug)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { cards: RoomOrderCard[]; capabilities?: FbRoleCapabilities };
      const next = data.cards ?? [];
      const waitingIds = next.filter((c) => c.stage === "waiting").map((c) => c.order.id);
      // Chime for a new order, never for what was already there when the page opened.
      if (seen.current && waitingIds.some((id) => !seen.current?.has(id))) playRoomOrderChime();
      seen.current = new Set([...(seen.current ?? []), ...waitingIds]);
      setCards(next);
      if (data.capabilities) setCapabilities(data.capabilities);
    } catch {
      /* Offline for a moment: the next poll tries again. */
    } finally {
      setLoaded(true);
    }
  }, [slug]);

  // It asks again by itself below, so no second check here.
  useFbRealtime(tenantId, load, true, { dataCheckMs: 0 });
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), ROOM_ORDER_QUEUE_POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const waiting = cards.filter((c) => c.stage === "waiting");
  const late = waiting.filter((c) => roomOrderWaitingTooLong(c.order, now)).length;
  useEffect(() => onWaitingCount(waiting.length, late), [waiting.length, late, onWaitingCount]);

  const money = (n: number) => formatPricingAmount(n, currency);

  const act = async (card: RoomOrderCard, body: Record<string, unknown>) => {
    setBusy(card.order.id);
    try {
      const res = await fetch(`/api/hotel/fb/room-orders/${card.order.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data } as { ok: boolean; data: { error?: string; needsPin?: boolean; delivered?: boolean; changeGiven?: number } };
    } finally {
      setBusy(null);
    }
  };

  const accept = async (card: RoomOrderCard) => {
    const { ok, data } = await act(card, { action: "accept" });
    if (!ok) toastError("Not accepted", data.error ?? "Try again.");
    else toastSuccess(`Room ${card.roomCode ?? ""} accepted`, "Sent to the kitchen. The guest sees it's accepted.");
    await load();
  };

  const openDecline = (card: RoomOrderCard) => {
    setDeclineTarget(card);
    setDeclineReason("");
    setDeclinePin("");
    setDeclineNeedsPin(false);
    setDeclineError(null);
  };

  const confirmDecline = async () => {
    if (!declineTarget) return;
    if (!declineReason.trim()) {
      setDeclineError("Give the guest a reason.");
      return;
    }
    const { ok, data } = await act(declineTarget, { action: "decline", reason: declineReason.trim(), managerPin: declinePin.trim() || undefined });
    if (!ok) {
      if (data.needsPin) setDeclineNeedsPin(true);
      setDeclineError(data.error ?? "Try again.");
      return;
    }
    toastSuccess("Order declined", "The guest sees your reason on their phone.");
    setDeclineTarget(null);
    await load();
  };

  const openDeliver = (card: RoomOrderCard) => {
    setDeliverTarget(card);
    setSettle(card.payment === "room" && !card.cashOnly ? "room" : "cash");
    setCashReceived("");
    setDeliverError(null);
  };

  const tendered = cashReceived.trim() === "" ? null : Number(cashReceived);
  const cashCheck =
    deliverTarget && settle === "cash" ? resolveOutletPayment({ billTotal: deliverTarget.order.subtotal, method: "cash", tendered }) : null;

  const confirmDeliver = async () => {
    if (!deliverTarget) return;
    if (cashCheck && !cashCheck.ok) {
      setDeliverError(cashCheck.error);
      return;
    }
    const target = deliverTarget;
    const { ok, data } = await act(target, { action: "deliver", settle, tendered: settle === "cash" ? tendered : null });
    if (!ok) {
      setDeliverError(data.error ?? "Try again.");
      if (data.delivered) {
        // Served but not settled: keep the dialog open to take the money another way.
        setSettle("cash");
        await load();
      }
      return;
    }
    const change = Number(data.changeGiven) || 0;
    toastSuccess(
      `Room ${target.roomCode ?? ""} delivered`,
      settle === "room" ? `${money(target.order.subtotal)} on the room bill.` : `${settle === "cash" ? "Cash" : "POS"} ${money(target.order.subtotal)}${change > 0 ? ` · change ${money(change)}` : ""}.`,
    );
    setDeliverTarget(null);
    await load();
  };

  const canAct = capabilities?.canUsePos !== false;
  const declineBusy = declineTarget !== null && busy === declineTarget.order.id;
  const deliverBusy = deliverTarget !== null && busy === deliverTarget.order.id;

  return (
    <div hidden={hidden} className="space-y-3">
      <AlertDialog open={declineTarget !== null} onOpenChange={(open) => !open && !declineBusy && setDeclineTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Decline Room {declineTarget?.roomCode}&rsquo;s order?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-left text-sm text-slate-600">
                <p>The guest sees &ldquo;Declined&rdquo; and your reason on their phone. Nothing goes on their bill.</p>
                <ReasonPicker idPrefix="room-order-decline" reasons={ROOM_ORDER_DECLINE_REASONS} value={declineReason} required disabled={declineBusy} onChange={(v) => { setDeclineReason(v); setDeclineError(null); }} />
                {declineNeedsPin ? <ManagerPinField idPrefix="room-order-decline" value={declinePin} disabled={declineBusy} onChange={setDeclinePin} /> : null}
                <HmsAlert message={declineError ?? ""} />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={declineBusy}>Keep order</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={declineBusy} className="gap-1.5" onClick={() => void confirmDecline()}>
              {declineBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Decline order
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deliverTarget !== null} onOpenChange={(open) => !open && !deliverBusy && setDeliverTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deliverTarget?.stage === "delivered_unpaid" ? "Take payment" : "Delivered"} · Room {deliverTarget?.roomCode}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-4 text-left text-sm text-slate-600">
                <div className="rounded-xl bg-emerald-50 px-4 py-3">
                  <p className="font-medium text-emerald-900">#{deliverTarget?.order.order_number} · {deliverTarget?.guestName}</p>
                  <p className="text-2xl font-bold tabular-nums text-slate-900">{deliverTarget ? money(deliverTarget.order.subtotal) : ""}</p>
                  <p className="text-slate-700">The guest chose: {deliverTarget ? paymentLabel(deliverTarget.payment) : ""}</p>
                </div>
                <div>
                  <p id="room-order-settle" className="mb-2 font-medium text-slate-800">How it&rsquo;s paid</p>
                  <div role="group" aria-labelledby="room-order-settle" className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ["room", "Room bill"],
                        ["cash", "Cash"],
                        ["pos", "PoS terminal"],
                      ] as const
                    ).map(([key, label]) => {
                      const off = key === "room" && (deliverTarget?.payment !== "room" || deliverTarget?.cashOnly);
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={settle === key}
                          disabled={deliverBusy || off}
                          onClick={() => {
                            setSettle(key);
                            setDeliverError(null);
                          }}
                          className={cn(
                            "min-h-11 rounded-xl border px-2 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50",
                            settle === key ? "border-emerald-600 bg-emerald-50 text-emerald-900" : "border-slate-200 text-slate-700 hover:bg-slate-50",
                          )}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {deliverTarget?.payment === "room" && deliverTarget.cashOnly ? (
                    <p className="mt-2 text-amber-900">This stay is now cash only, so it can&rsquo;t go on the room bill.</p>
                  ) : settle === "room" ? (
                    <p className="mt-2">Posted to the guest&rsquo;s bill now, as one food and drink line.</p>
                  ) : null}
                </div>
                {settle === "cash" ? (
                  <HmsField id="room-order-cash" label="Cash received" optional hint="Leave blank if the guest paid the exact amount.">
                    <input
                      id="room-order-cash"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      value={cashReceived}
                      disabled={deliverBusy}
                      onChange={(e) => {
                        setCashReceived(e.target.value);
                        setDeliverError(null);
                      }}
                      aria-describedby="room-order-cash-hint room-order-change"
                      className={hmsInput}
                    />
                  </HmsField>
                ) : null}
                <p id="room-order-change" aria-live="polite" className="font-medium text-slate-800">
                  {cashCheck?.ok && cashCheck.changeGiven > 0 ? `Change to give: ${money(cashCheck.changeGiven)}` : ""}
                </p>
                <HmsAlert message={deliverError ?? ""} />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deliverBusy}>Back</AlertDialogCancel>
            <Button type="button" disabled={deliverBusy} className="gap-1.5" onClick={() => void confirmDeliver()}>
              {deliverBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
              {settle === "room" ? "Delivered, charge the room" : `Delivered, ${settle === "cash" ? "cash" : "POS"} taken`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {!loaded ? (
        <p className="flex items-center gap-2 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading orders from rooms…
        </p>
      ) : cards.length === 0 ? (
        <HmsEmptyState
          art="basket"
          meaning="food"
          title="No orders from rooms"
          description="When a guest orders from their room, it lands here with a sound. Switch it on under Restaurant & Bar settings, Room service."
        />
      ) : (
        cards.map((card) => {
          const { order } = card;
          const isBusy = busy === order.id;
          const tooLong = roomOrderWaitingTooLong(order, now);
          const mins = minutesSince(order.created_at, now);
          const credit = card.credit;
          const items = order.items.filter((i) => i.kitchen_status !== "voided");
          return (
            <article
              key={order.id}
              aria-label={`Room ${card.roomCode ?? ""} order ${order.order_number}`}
              className={cn(
                "rounded-2xl border-2 bg-white p-4 shadow-sm",
                tooLong ? "border-rose-500 bg-rose-50" : card.stage === "waiting" ? "border-amber-300" : card.stage === "ready" ? "border-emerald-300" : "border-slate-200",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="flex flex-wrap items-center gap-2 font-heading text-lg font-semibold text-slate-900">
                    <BedDouble className="h-5 w-5 text-sky-700" aria-hidden />
                    Room {card.roomCode ?? "?"}
                    <span className="text-base font-normal text-slate-700">· {card.guestName}</span>
                  </p>
                  <p className="text-sm text-slate-700">
                    #{order.order_number} · placed {clockTime(order.created_at)}
                    {now !== null ? ` (${mins < 1 ? "just now" : `${openFor(order.created_at, now)} ago`})` : ""}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <p className="font-heading text-lg font-bold tabular-nums text-slate-900">{money(order.subtotal)}</p>
                  <HmsPill tone={card.payment === "room" ? "blue" : "slate"}>{paymentLabel(card.payment)}</HmsPill>
                  {tooLong ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-xs font-bold text-white">
                      <AlarmClock className="h-3.5 w-3.5" aria-hidden />
                      Waiting {openFor(order.created_at, now ?? undefined)}
                    </span>
                  ) : card.stage === "waiting" ? (
                    <HmsPill tone="amber">Waiting for you to accept</HmsPill>
                  ) : card.stage === "ready" ? (
                    <HmsPill tone="green">Ready to take up</HmsPill>
                  ) : card.stage === "delivered_unpaid" ? (
                    <HmsPill tone="amber">Delivered, not paid</HmsPill>
                  ) : (
                    <HmsPill tone="slate">In the kitchen</HmsPill>
                  )}
                </div>
              </div>

              <ul className="mt-3 space-y-1 text-sm text-slate-800">
                {items.map((item) => (
                  <li key={item.id}>
                    {item.quantity}× {item.name_snapshot}
                    {item.modifiers?.length ? <span className="text-slate-600"> ({item.modifiers.map((m) => m.option_name).join(", ")})</span> : null}
                    {item.notes ? <span className="block italic text-amber-900">Note: {item.notes}</span> : null}
                  </li>
                ))}
              </ul>
              {order.notes ? (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <span className="font-semibold">Guest&rsquo;s note:</span> {order.notes}
                </p>
              ) : null}

              <p className="mt-2 text-sm text-slate-700">
                {card.cashOnly ? <span className="font-medium text-amber-900">Cash-only stay. </span> : null}
                {!card.inHouse ? <span className="font-medium text-rose-800">No longer checked in. </span> : null}
                {credit
                  ? credit.limit != null
                    ? `Owes ${money(credit.balance)} of a ${money(credit.limit)} limit${credit.pendingRoomOrders > 0 ? `, plus ${money(credit.pendingRoomOrders)} in room orders not yet on the bill` : ""}.`
                    : `Owes ${money(credit.balance)} (no credit limit)${credit.pendingRoomOrders > 0 ? `, plus ${money(credit.pendingRoomOrders)} in room orders not yet on the bill` : ""}.`
                  : null}
                {credit?.level === "over" ? <span className="font-semibold text-rose-800"> Over the limit.</span> : credit?.level === "near" ? <span className="font-medium text-amber-900"> Close to the limit.</span> : null}
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                {card.stage === "waiting" && canAct ? (
                  <button type="button" disabled={isBusy} onClick={() => void accept(card)} className={hmsButton.primary}>
                    {isBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                    Accept
                  </button>
                ) : null}
                {(card.stage === "ready" || card.stage === "delivered_unpaid") && capabilities?.canCloseOrder !== false ? (
                  <button type="button" disabled={isBusy} onClick={() => openDeliver(card)} className={hmsButton.primary}>
                    <Check className="h-4 w-4" aria-hidden />
                    {card.stage === "ready" ? "Delivered" : "Take payment"}
                  </button>
                ) : null}
                {card.extension ? (
                  <a href={`tel:${card.extension}`} className={hmsButton.secondary}>
                    <Phone className="h-4 w-4 text-slate-600" aria-hidden />
                    Call room · ext. {card.extension}
                  </a>
                ) : null}
                {card.stage !== "delivered_unpaid" && capabilities?.canVoidOrder !== false ? (
                  <button type="button" disabled={isBusy} onClick={() => openDecline(card)} className={cn(hmsButton.danger, "min-h-10")}>
                    <X className="h-4 w-4" aria-hidden />
                    Decline
                  </button>
                ) : null}
              </div>
            </article>
          );
        })
      )}
    </div>
  );
}
