import { newClientRef, type EnqueueInput, type OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Kitchen status moves that can wait on the device (plan section 7). Pure builders, shared by the board,
 * tested in Node and copied (by hand) into public/hms-offline-shell.js. Only forward moves are queued.
 * Never queued: sold out (it changes the POS menu) and anything about new tickets (they arrive from other devices).
 */

export const KITCHEN_APP = "kitchen";
export const KITCHEN_SNAPSHOT = "kitchen:board";
/** A board copy older than this is not worth showing (ms). */
export const KITCHEN_SNAPSHOT_TTL_MS = 4 * 3_600_000;
/** Matches KITCHEN_MAX_ACTION_AGE_HOURS on the server. */
export const KITCHEN_MAX_AGE_HOURS = 4;

export const KITCHEN_KINDS = {
  preparing: "kitchen-preparing",
  ready: "kitchen-ready",
  served: "kitchen-served",
} as const;

export type KitchenMove = keyof typeof KITCHEN_KINDS;
export type KitchenBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

/** Moves on one dish replay in the order they were made. */
export const kitchenItemKey = (itemId: string) => `kitchen-item:${itemId}`;

export function kitchenMoveAction(itemId: string, move: KitchenMove, label: string, clientRef = newClientRef()): KitchenBuilt {
  return {
    clientRef,
    kind: KITCHEN_KINDS[move],
    recordKey: kitchenItemKey(itemId),
    endpoint: `/api/hotel/fb/order-items/${itemId}`,
    payload: { kitchenStatus: move },
    label,
    maxAgeHours: KITCHEN_MAX_AGE_HOURS,
  };
}

const RANK: Record<string, number> = { pending: 0, preparing: 1, ready: 2, served: 3 };
const TO: Record<string, string> = { [KITCHEN_KINDS.preparing]: "preparing", [KITCHEN_KINDS.ready]: "ready", [KITCHEN_KINDS.served]: "served" };

/**
 * The status a dish should show now: the server's status moved forward by moves still waiting to be sent.
 * Items that need review or failed are ignored (the server's answer is the truth for those).
 */
export function overlayKitchenStatus(
  itemId: string,
  serverStatus: string,
  items: Pick<OutboxItem, "recordKey" | "state" | "kind">[],
): { status: string; notSent: boolean } {
  let status = serverStatus;
  let notSent = false;
  for (const item of items) {
    if (item.recordKey !== kitchenItemKey(itemId)) continue;
    if (item.state !== "pending" && item.state !== "sending") continue;
    notSent = true;
    const to = TO[item.kind];
    if (to && (RANK[to] ?? -1) > (RANK[status] ?? -1)) status = to;
  }
  return { status, notSent };
}
