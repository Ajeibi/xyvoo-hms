import { startBackupCheck } from "@/lib/hms/backup-check";
import type { LiveArea } from "@/lib/hms/live-stamp";

/** How often to ask whether anything changed, in case live updates never arrive. */
const CHECK_MS = 10_000;
/** Once a live update has arrived, the checks are only a safety net. */
const PROVEN_LIVE_CHECK_MS = 30_000;

/**
 * Asks the server now and then whether anything in the area has changed, and calls `onChange` only when it has.
 * `heard` says whether a live update has really arrived. Returns the function that stops it.
 */
export function startLiveCheck(slug: string, area: LiveArea, heard: () => boolean, onChange: () => void): () => void {
  let last: string | null = null;
  let stopped = false;

  const check = async () => {
    const res = await fetch(`/api/hotel/live-check?${new URLSearchParams({ slug, area })}`, { cache: "no-store" });
    if (!res.ok) return;
    const { stamp } = (await res.json()) as { stamp?: string };
    if (!stamp || stopped) return;
    const changed = last !== null && stamp !== last;
    last = stamp;
    if (changed) onChange();
  };

  // The first answer is what later ones are compared with, so ask for it straight away.
  void check().catch(() => undefined);
  const stop = startBackupCheck(check, () => (heard() ? PROVEN_LIVE_CHECK_MS : CHECK_MS));
  return () => {
    stopped = true;
    stop();
  };
}
