"use client";

import { useOffline } from "@/components/hms/pwa/offline/offline-context";

/**
 * "Update available". Never reloads by itself in the middle of a form or with unsent items: the button
 * is held back with the reason until it is safe. A required update (the server's minimum version) is
 * stronger, but saved actions stay in the device's store and are sent after the reload.
 */
export function UpdatePrompt() {
  const { state, manager } = useOffline();
  if (!manager || (!state.updateReady && !state.updateRequired)) return null;
  const blocked = state.updateRequired ? null : state.updateBlocked;
  return (
    <div
      role={state.updateRequired ? "alertdialog" : "status"}
      aria-live="polite"
      data-testid="update-prompt"
      className="fixed bottom-4 left-1/2 z-[90] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl"
    >
      <p className="text-sm font-semibold text-slate-900">{state.updateRequired ? "Update required" : "Update available"}</p>
      <p className="text-sm text-slate-600">
        {state.updateRequired
          ? "This version of the app is too old to keep working. Update now. Anything saved on this device will be sent afterwards."
          : "A newer version of the app is ready."}
      </p>
      {blocked ? <p className="text-sm font-medium text-amber-800">{blocked}</p> : null}
      <button
        type="button"
        disabled={Boolean(blocked)}
        onClick={() => manager.applyUpdate()}
        className="min-h-11 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        Update now
      </button>
    </div>
  );
}
