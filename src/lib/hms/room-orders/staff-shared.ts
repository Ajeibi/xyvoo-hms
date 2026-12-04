import type { FbOrderWithItems } from "@/lib/hms/fb-types";
import type { CreditLimitState } from "@/lib/hms/folio-credit-limits-shared";

/**
 * In-room ordering, staff side (docs/HMS_ROOM_SERVICE_PLAN.md, RS-6 to RS-8). Shared by the
 * outlet's "From rooms" queue, the front desk and their API routes. Client-safe: no server imports.
 */

/** A room order nobody has accepted after this long turns red and shows on the front desk. */
export const ROOM_ORDER_WAIT_ALERT_MINUTES = 5;

/** The queue checks for new room orders this often, on top of the live updates. */
export const ROOM_ORDER_QUEUE_POLL_MS = 20_000;

export const ROOM_ORDER_DECLINE_REASON_MAX = 200;

/** Quick picks for "Decline". The guest sees the reason, so it is written for them. */
export const ROOM_ORDER_DECLINE_REASONS = [
  "The kitchen is closed right now.",
  "Something you ordered has just run out.",
  "We're too busy to deliver soon. Please call the front desk.",
  "We couldn't reach your room. Please call the front desk.",
] as const;

export type RoomOrderStaffStage = "waiting" | "in_kitchen" | "ready" | "delivered_unpaid";

export type RoomOrderCard = {
  order: FbOrderWithItems;
  roomCode: string | null;
  /** What to dial for "Call room": the room's own extension, or its number when none is set. */
  extension: string | null;
  guestName: string;
  payment: "room" | "on_delivery";
  /** The stay is set to pay as it goes: room charges are off. */
  cashOnly: boolean;
  /** Stay still checked in (a room charge needs it). */
  inHouse: boolean;
  /** The guest's bill against their limit, plus room orders not on the bill yet. */
  credit: (CreditLimitState & { pendingRoomOrders: number }) | null;
  stage: RoomOrderStaffStage;
};

const live = (items: FbOrderWithItems["items"]) => items.filter((i) => i.kitchen_status !== "voided");
/** The delivery fee line is written as served when the order is made; it never goes to the kitchen. */
const food = (items: FbOrderWithItems["items"]) => live(items).filter((i) => i.menu_item_id !== null);

/** Where the order is for the outlet: waiting to be accepted, cooking, ready to take up, or delivered but not paid. */
export function roomOrderStaffStage(order: Pick<FbOrderWithItems, "status" | "guest_accepted_at" | "sent_to_kitchen_at" | "items">): RoomOrderStaffStage {
  if (order.status === "open" && !order.guest_accepted_at && !order.sent_to_kitchen_at) return "waiting";
  const dishes = food(order.items);
  if (dishes.length > 0 && dishes.every((i) => i.kitchen_status === "served")) return "delivered_unpaid";
  if (dishes.length > 0 && dishes.every((i) => i.kitchen_status === "ready" || i.kitchen_status === "served")) return "ready";
  return "in_kitchen";
}

/** Whole minutes since `since`, or 0 before the clock is known. */
export function minutesSince(since: string, now: number | null): number {
  if (now === null) return 0;
  return Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
}

/** Placed, not yet accepted, and waiting longer than the hotel should let a guest wait. */
export function roomOrderWaitingTooLong(order: Pick<FbOrderWithItems, "status" | "guest_accepted_at" | "sent_to_kitchen_at" | "created_at">, now: number | null): boolean {
  if (order.status !== "open" || order.guest_accepted_at || order.sent_to_kitchen_at) return false;
  return now !== null && minutesSince(order.created_at, now) >= ROOM_ORDER_WAIT_ALERT_MINUTES;
}

export function paymentLabel(payment: RoomOrderCard["payment"]): string {
  return payment === "room" ? "Charge to room" : "Pay on delivery";
}

/** A room order on the front desk: which room has been kept waiting, and for how long. */
export type WaitingRoomOrder = { id: string; orderNumber: string; roomCode: string | null; placedAt: string; total: number };
