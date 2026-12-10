import type { SupabaseClient } from "@supabase/supabase-js";
import type { OfflineOutcome } from "@/lib/hms/offline-contract";
import { monthStartOf } from "@/lib/hms/accounting-period-utils";

/*
 * Back-office clash rules (offline plan section 6, OF-9), shared by the accounts, purchasing, HR and settings
 * routes. Each returns a refusal (409) or null. runOfflineAction files a refusal of an action that waited on a
 * device into Needs attention for the department's head, so it never lands in the books unseen.
 */

type Refusal = Extract<OfflineOutcome, { refused: string }>;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function monthName(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1] ?? ""} ${y}`;
}

/** The database's own words when a journal touches a closed month (migration 20261126100000). */
export const isClosedBooksError = (message: string | null | undefined) => /books for .* are closed/i.test(message ?? "");

export function periodClosedRefusal(date: string): Refusal {
  return {
    refused: `The books for ${monthName(date)} are closed, so this entry wasn't posted. Reopen the month on the Period close page, or post it with a date in an open month.`,
    code: "period_closed",
    status: 409,
  };
}

/** A journal dated in a closed month is refused before anything is written. */
export async function closedPeriodRefusal(service: SupabaseClient, tenantId: string, entryDate: string): Promise<Refusal | null> {
  const { data, error } = await service
    .schema("hotel")
    .from("accounting_periods")
    .select("status")
    .eq("tenant_id", tenantId)
    .eq("period_month", monthStartOf(entryDate))
    .maybeSingle();
  // No table yet (migration not run) or no row: the month is open. The database trigger is the last word anyway.
  if (error || !data) return null;
  return data.status === "closed" ? periodClosedRefusal(entryDate) : null;
}

/** True when the record was changed after the version the device saw. No version on either side: no clash. */
export function changedSince(baseVersion: string | null | undefined, current: string | null | undefined): boolean {
  if (!baseVersion || !current) return false;
  const a = Date.parse(baseVersion);
  const b = Date.parse(current);
  if (Number.isNaN(a) || Number.isNaN(b)) return baseVersion !== current;
  return b > a;
}

/** Only the fields this change touches, from the record as it is now, for the "As it is now" side. */
export function pickFields(current: Record<string, unknown>, fields: Iterable<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in current) out[f] = current[f];
  return out;
}

/**
 * A staff record, setting or rate changed by someone else since the device saw it. Plan section 6: the later
 * change is shown next to the current one, and the head of department picks (`pick`).
 */
export function changedSinceRefusal(what: string, current: Record<string, unknown>, record?: { type: string; ref: string }): Refusal {
  return {
    refused: `${what} was changed by someone else after this screen loaded it, so this wasn't saved over their change. Reload to see theirs; a change made offline goes to Needs attention to pick one.`,
    code: "conflict",
    status: 409,
    current,
    pick: true,
    ...(record ? { record } : {}),
  };
}
