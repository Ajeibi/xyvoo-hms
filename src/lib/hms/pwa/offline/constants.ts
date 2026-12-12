/**
 * Shared numbers and names for HMS offline mode (service worker, local store, outbox).
 * Bump HMS_APP_VERSION on a release that changes the outbox or the worker's behaviour in a way an old
 * copy can't cope with, and raise HMS_APP_MIN_VERSION (env) to force old installs to update.
 */

/** This build's version. The status route compares it with the minimum the server accepts. */
export const HMS_APP_VERSION = 2;

/**
 * The oldest build the server accepts when HMS_APP_MIN_VERSION isn't set. Raised to 2 for OF-11: version 1 copies
 * don't hear a manager's sign-out and can't read outbox format 2, so they must update.
 */
export const HMS_APP_MIN_VERSION_DEFAULT = 2;

/**
 * Shape of an item in the outbox. Older shapes are upgraded by migrateOutboxItem.
 *   1: first shape (OF-1..OF-10); method missing meant POST.
 *   2: OF-11; method always written, and the app version that made the item.
 */
export const OUTBOX_FORMAT = 2;

/** Device clock this far from the server's clock gets flagged (ms). */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** Snapshots older than this are thrown away (ms). */
export const DEFAULT_SNAPSHOT_TTL_MS = 24 * 3_600_000;

/** Delay before the next attempt after a failed one, doubling up to the cap (ms). */
export const RETRY_BASE_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;

/** Apps (departments) that never keep a snapshot on the device: money and people records, and a point of sale's till and stock. */
export const NO_SNAPSHOT_APPS: readonly string[] = ["accounts", "hr", "purchasing", "cashier", "outlet"];

/** A device holding unsynced changes this long while in contact with the server is stuck (plan 8). */
export const STUCK_ONLINE_MS = 2 * 3_600_000;
/** ...or this long in total, online or not. */
export const STUCK_TOTAL_MS = 24 * 3_600_000;

/** Actions older than this need approval (hours, plan decision 7). Each action type can set a shorter limit. */
export const DEFAULT_MAX_ACTION_AGE_HOURS = 72;

export const dbNameFor = (slug: string, userId: string) => `xyvoo-${slug}-${userId}`;
/** Which user's store is current for a hotel on this device (used to retire another person's store). */
export const activePointerKey = (slug: string) => `xyvoo-hms-active:${slug}`;
