"use client";

import { CloudOff, RefreshCw } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";

const timeOf = (ms: number) => {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

/**
 * The one line that says this is the same screen without a connection: "Offline · data as of 14:05 · 0 waiting".
 * After the connection comes back on a saved copy, it offers to load the live screen.
 */
export function OfflineStrip() {
  const { state, openQueue } = useOffline();
  // Not waiting for `ready` (the local store): "offline" is known before it opens.
  const waiting = state.counts.pending + state.counts.sending + state.counts.review + state.counts.failed;

  if (!state.online) {
    return (
      <div role="status" data-testid="offline-strip" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 sm:px-6">
        <CloudOff className="h-3.5 w-3.5" aria-hidden />
        <span>Offline</span>
        {state.asOf ? (
          <>
            <span aria-hidden>·</span>
            <span>data as of {timeOf(state.asOf)}</span>
          </>
        ) : null}
        <span aria-hidden>·</span>
        <button type="button" onClick={openQueue} className="underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">
          {waiting} waiting
        </button>
      </div>
    );
  }

  if (state.fromCopy) {
    return (
      <div role="status" data-testid="offline-strip" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 sm:px-6">
        <span>Back online. This screen is still the saved copy{state.asOf ? ` from ${timeOf(state.asOf)}` : ""}.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-1 rounded-full border border-blue-300 bg-white px-2.5 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <RefreshCw className="h-3 w-3" aria-hidden />
          Load live
        </button>
      </div>
    );
  }
  return null;
}
