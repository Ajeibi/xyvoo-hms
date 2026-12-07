/**
 * Shared numbers and names for HMS offline mode (service worker, local store, outbox).
 * Bump HMS_APP_VERSION on a release that changes the outbox or the worker's behaviour in a way an old
 * copy can't cope with, and raise HMS_APP_MIN_VERSION (env) to force old installs to update.
 */

/** This build's version. The status route compares it with the minimum the server accepts. */
export const HMS_APP_VERSION = 1;

/** Shape of an item in the outbox. Older shapes are upgraded by migrateOutboxItem. */
export const OUTBOX_FORMAT = 1;

/** Device clock this far from the server's clock gets flagged (ms). */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** Snapshots older than this are thrown away (ms). */
export const DEFAULT_SNAPSHOT_TTL_MS = 24 * 3_600_000;

/** Delay before the next attempt after a failed one, doubling up to the cap (ms). */
export const RETRY_BASE_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;

/** Apps (departments) that never keep a snapshot on the device: money and people records, and a point of sale's till and stock. */
export const NO_SNAPSHOT_APPS: readonly string[] = ["accounts", "hr", "purchasing", "cashier", "outlet"];

/** Actions older than this need approval (hours, plan decision 7). Each action type can set a shorter limit. */
export const DEFAULT_MAX_ACTION_AGE_HOURS = 72;

export const dbNameFor = (slug: string, userId: string) => `xyvoo-${slug}-${userId}`;
/** Which user's store is current for a hotel on this device (read by the data-free offline shell). */
export const activePointerKey = (slug: string) => `xyvoo-hms-active:${slug}`;
export const shellPath = (slug: string, dept: string) => `/hms/${slug}/offline/${dept}`;
