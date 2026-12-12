import { newClientRef, type EnqueueInput } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Kitchen status moves that can wait on the device (plan section 7). Pure builders, used by the board through
 * useHmsMutate, tested in Node. Only forward moves are queued.
 * Each carries an overlay on the "kitchen-items" list (offline plan OF-4), so it shows at once as "Not synced yet".
 * Never queued: sold out (it changes the POS menu) and anything about new tickets (they arrive from other devices).
 */

export const KITCHEN_APP = "kitchen";
export const KITCHEN_SNAPSHOT = "kitchen:board";
/** A board copy older than this is not worth showing (ms). */
export const KITCHEN_SNAPSHOT_TTL_MS = 4 * 3_600_000;
/** Matches KITCHEN_MAX_ACTION_AGE_HOURS on the server. */
export const KITCHEN_MAX_AGE_HOURS = 4;
/** F&B till tickets kept in the outbox are taken by the server for this long; prices and stock move on after that. */
export const FB_OFFLINE_MAX_AGE_HOURS = 12;

export const KITCHEN_KINDS = {
  preparing: "kitchen-preparing",
  ready: "kitchen-ready",
  served: "kitchen-served",
} as const;

export type KitchenMove = keyof typeof KITCHEN_KINDS;
export type KitchenBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

/** Overlay list the board reads (one row per dish). */
export const KITCHEN_ITEMS = "kitchen-items";
const ORDER = ["pending", "preparing", "ready", "served"] as const;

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
    overlay: [
      {
        collection: KITCHEN_ITEMS,
        key: itemId,
        op: "patch",
        patch: { kitchen_status: move },
        forward: { field: "kitchen_status", order: ORDER },
        unless: { field: "kitchen_status", values: ["voided"] },
      },
    ],
  };
}
