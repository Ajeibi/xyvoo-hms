import { z } from "zod";
import { queueableMetaSchema } from "@/lib/hms/pwa/queueable";

/*
 * Kitchen status moves that can wait on a device (plan section 7): mark a dish started (preparing), ready, served.
 * They only ever move an item forward, so sending one twice is harmless, and one that someone else already
 * moved past goes back as a conflict (needs review). New tickets are NOT here: they come from other devices
 * and need the network by nature. Sold out (86) stays online only because it changes the POS menu.
 */

/** A ticket's status is stale after a few hours, so older queued moves are refused. */
export const KITCHEN_MAX_ACTION_AGE_HOURS = 4;

export const kitchenMetaSchema = queueableMetaSchema;

export const KITCHEN_TARGETS = ["preparing", "ready", "served"] as const;
export type KitchenTarget = (typeof KITCHEN_TARGETS)[number];

export const kitchenStatusBody = z
  .object({
    slug: z.string().min(1),
    clientRef: z.string().min(8),
    kitchenStatus: z.enum(KITCHEN_TARGETS),
  })
  .merge(kitchenMetaSchema.pick({ offlineAt: true, clockSkewMs: true }));

const RANK: Record<string, number> = { pending: 0, preparing: 1, ready: 2, served: 3 };

export type KitchenMoveVerdict =
  | { kind: "apply" }
  /** Already where the cook wanted it (a second device, or a repeat): nothing to write, nothing to review. */
  | { kind: "already" }
  | { kind: "conflict"; message: string }
  | { kind: "refuse"; message: string };

const WORD: Record<string, string> = { pending: "waiting", preparing: "started", ready: "ready", served: "served" };

/** Pure rule: may this item go from its current status to the target? `name` is the dish, for the message. */
export function judgeKitchenMove(current: string | null, target: KitchenTarget, name: string): KitchenMoveVerdict {
  if (current === null) {
    return { kind: "conflict", message: "This dish is no longer on the kitchen board, so your update was not applied. Check the ticket." };
  }
  if (current === "voided") {
    return { kind: "conflict", message: `${name} was cancelled, so your update was not applied.` };
  }
  const from = RANK[current];
  const to = RANK[target];
  if (from === undefined) return { kind: "refuse", message: "This dish is in a state the kitchen can't change." };
  if (from === to) return { kind: "already" };
  if (from > to) {
    return {
      kind: "conflict",
      message: `${name} was already marked ${WORD[current]} by someone else, so "${WORD[target]}" was not applied. Look at the ticket and decide.`,
    };
  }
  if (target === "served" && current !== "ready") {
    return { kind: "refuse", message: `${name} must be marked ready before it can be served.` };
  }
  return { kind: "apply" };
}
