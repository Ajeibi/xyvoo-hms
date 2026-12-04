import { z } from "zod";

/*
 * Service points of sale (outlets plan, Phase 8): fixed time items ("1 hour browsing") and the stock a service
 * uses up each time it is sold ("printing a page" uses 1 sheet of paper). Pure, so the screens, the routes and the
 * tests agree. The database function outlet_record_sale takes the used-up stock off the shelf (migration
 * 20270107100000).
 */

/** What one of a service uses up. */
export type ServiceUse = { consumableId: string; qty: number };

/** A service's set-up: the time it sells (minutes, or null) and what it uses up. */
export type ServiceSetup = { minutes: number | null; uses: ServiceUse[] };

export const EMPTY_SETUP: ServiceSetup = { minutes: null, uses: [] };

/** Common lengths offered as quick picks for a time item. */
export const TIME_PRESETS = [15, 30, 60, 120, 180] as const;

export const MAX_MINUTES = 10080; // a week
export const MAX_USES = 20;

export const ServiceSetupSchema = z.object({
  minutes: z.preprocess(
    (v) => (v === "" || v === undefined || v === null ? null : v),
    z.coerce.number({ message: "Enter the minutes as a number." }).int("Whole minutes only.").min(1, "At least 1 minute.").max(MAX_MINUTES, "A week at most.").nullable(),
  ),
  uses: z
    .array(
      z.object({
        consumableId: z.string().uuid(),
        qty: z.coerce.number({ message: "Enter how many are used." }).positive("Use more than 0.").max(100000),
      }),
    )
    .max(MAX_USES, `${MAX_USES} items at most.`)
    .default([]),
});

export type ServiceSetupInput = z.infer<typeof ServiceSetupSchema>;

/** "1 h", "1 h 30 min", "45 min", "2 days 3 h". */
export function formatMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  const days = Math.floor(m / 1440);
  const hours = Math.floor((m % 1440) / 60);
  const mins = m % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours) parts.push(`${hours} h`);
  if (mins || !parts.length) parts.push(`${mins} min`);
  return parts.join(" ");
}

/**
 * Checks a set-up against the outlet's products: the service must be a service, everything it uses must be a
 * stock item or used-up item of the same outlet, and no item twice. Returns the error in plain words, or null.
 */
export function setupProblem(
  productId: string,
  input: ServiceSetupInput,
  products: readonly { id: string; name: string; kind: string }[],
): string | null {
  const byId = new Map(products.map((p) => [p.id, p]));
  const product = byId.get(productId);
  if (!product) return "Unknown product.";
  if (product.kind !== "service") return "Only a service can have a time or items it uses up.";
  const seen = new Set<string>();
  for (const u of input.uses) {
    const used = byId.get(u.consumableId);
    if (!used || u.consumableId === productId) return "Pick an item from this point of sale's list.";
    if (used.kind === "service") return `${used.name} is a service, so it has no stock to use up.`;
    if (seen.has(u.consumableId)) return `${used.name} is listed twice.`;
    seen.add(u.consumableId);
  }
  return null;
}

/** What one of a service costs: what it uses up at today's average cost. */
export function serviceCost(uses: readonly ServiceUse[], avgCost: ReadonlyMap<string, number>): number {
  return Math.round(uses.reduce((sum, u) => sum + u.qty * (avgCost.get(u.consumableId) ?? 0), 0) * 10000) / 10000;
}

/** The time a basket sells: each time item's minutes times how many. */
export function basketMinutes(lines: readonly { qty: number; minutes: number | null }[]): number {
  return lines.reduce((sum, l) => sum + (l.minutes ? l.minutes * l.qty : 0), 0);
}
