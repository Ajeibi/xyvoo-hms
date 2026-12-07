"use client";

/** For any screen that shows a saved copy: "Saved copy from 14:05. Not live." Pass the time it was fetched (ms). */
export function SavedCopyBanner({ fetchedAt }: { fetchedAt: number }) {
  const time = new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900">
      Saved copy from {time}. Not live.
    </div>
  );
}

/** The small marker on an item that was made offline and has not been sent. */
export function NotSentYet() {
  return <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">Not synced yet</span>;
}
