import type { OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Reception actions that can wait on the device (offline plan OF-6, OF-7). The real front desk screens send them
 * through useHmsMutate; these are the shared names, keys and age limits.
 * Queued: payments (cash or card machine) with a receipt number from this device's own series, check-in, check-out
 * and room assignment. The server settles clashes when they sync (a room taken first leaves the booking without a
 * room and suggests free ones; a check-out stands and anything owed after it goes to Needs attention).
 * Never queued: refunds.
 */

/** Actions on one stay replay in the order they were made. */
export const rcStayKey = (reservationId: string) => `rc-stay:${reservationId}`;

export const RC_PAYMENT_KIND = "folio-payment";
/** Money taken offline is accepted by the server for this long (the cash-up must see it). */
export const RC_PAYMENT_MAX_AGE_HOURS = 72;

export const RC_STAY_KINDS = {
  checkIn: "rc-check-in",
  checkOut: "rc-check-out",
  assignRoom: "rc-assign-room",
} as const;
/** Match CHECK_IN_MAX_AGE_HOURS, CHECK_OUT_MAX_AGE_HOURS and ASSIGN_MAX_AGE_HOURS on the server. */
export const RC_CHECK_IN_MAX_AGE_HOURS = 24;
export const RC_CHECK_OUT_MAX_AGE_HOURS = 72;
export const RC_ASSIGN_MAX_AGE_HOURS = 24;

/** Overlay list the arrivals screen reads, keyed by reservation id (offline plan OF-7). */
export const RC_ARRIVALS = "rc-arrivals";
const STAY_CLOSED = ["checked_out", "cancelled", "no_show"] as const;
/** A check-in or room picked on this device shows on the arrivals row at once, marked "Not synced yet". */
export function arrivalOverlay(reservationId: string, patch: Record<string, unknown>): OverlayOp[] {
  return [{ collection: RC_ARRIVALS, key: reservationId, op: "patch", patch, unless: { field: "status", values: STAY_CLOSED } }];
}
