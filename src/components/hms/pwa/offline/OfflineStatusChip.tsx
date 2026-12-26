"use client";

import { CloudOff, RefreshCw, TriangleAlert, Wifi } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";

/** Header chip: Online, Offline, Syncing (n), or Needs review (n). Opens the Sync queue. */
export function OfflineStatusChip() {
  const { state, openQueue } = useOffline();
  if (!state.ready) return null;
  const waiting = state.counts.pending + state.counts.sending;
  const review = state.counts.review + state.counts.failed;

  let label = "Online";
  let tone = "border-emerald-200 bg-emerald-50 text-emerald-800";
  let Icon = Wifi;
  if (!state.online) {
    label = waiting ? `Offline (${waiting} waiting)` : "Offline";
    tone = "border-amber-300 bg-amber-50 text-amber-900";
    Icon = CloudOff;
  } else if (review > 0) {
    label = `Needs review (${review})`;
    tone = "border-red-200 bg-red-50 text-red-800";
    Icon = TriangleAlert;
  } else if (state.syncing || waiting > 0) {
    label = `Syncing (${waiting || state.counts.total})`;
    tone = "border-blue-200 bg-blue-50 text-blue-800";
    Icon = RefreshCw;
  }

  return (
    <button
      type="button"
      onClick={openQueue}
      aria-label={`${label}. Open the sync queue.`}
      data-testid="offline-chip"
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2 sm:px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${tone}`}
    >
      <Icon className={`h-3.5 w-3.5 ${state.syncing ? "animate-spin" : ""}`} aria-hidden />
      <span className="max-sm:hidden">{label}</span>
      {review + waiting > 0 ? <span className="sm:hidden">{review + waiting}</span> : null}
    </button>
  );
}
