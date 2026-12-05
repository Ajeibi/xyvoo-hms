"use client";

/**
 * Wraps the Reception screens (front desk, reservations, guests).
 *
 * Offline-first (docs/HMS_OFFLINE_PLAN.md, OF-1): offline, these are the same screens as online, served from the
 * device's saved copy with the offline strip on top. The old offline desk and the dimming of every control are no
 * longer mounted. Until saving offline arrives (OF-3), a change made offline is stopped with a plain message by the
 * OfflineProvider, while reading, searching and filtering work as usual. ReceptionOfflineDesk and
 * ReceptionOfflineSaver are kept until OF-12 removes them.
 */
export function ReceptionOfflineArea({ children }: { slug: string; children: React.ReactNode }) {
  return <>{children}</>;
}
