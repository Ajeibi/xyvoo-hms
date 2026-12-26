import { SCREEN_OPENED_EVENT, screenLocked } from "@/lib/hms/pwa/device-lock";

/** A check that never answers must not stop the ones after it. */
const GIVE_UP_MS = 30_000;

/**
 * Runs `check` again and again, in case a live update never arrives. The next wait starts when the last check has
 * answered, so a slow server is never asked twice at once.
 *
 * Nothing is asked while the page is hidden, the device is offline or the screen is locked. It asks straight away
 * when the page is back in view, the connection returns or the screen is unlocked.
 */
export function startBackupCheck(check: () => unknown, waitMs: () => number): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;

  const canAsk = () => document.visibilityState === "visible" && navigator.onLine && !screenLocked();

  const wait = () => {
    if (timer) clearTimeout(timer);
    timer = stopped ? null : setTimeout(() => void run(), waitMs());
  };

  const run = async () => {
    if (running || stopped) return;
    if (canAsk()) {
      running = true;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(check),
          new Promise((done) => {
            giveUp = setTimeout(done, GIVE_UP_MS);
          }),
        ]);
      } catch {
        /* No answer: keep what is on the screen and ask again next time. */
      } finally {
        clearTimeout(giveUp);
        running = false;
      }
    }
    wait();
  };

  const back = () => {
    if (canAsk()) void run();
  };

  wait();
  document.addEventListener("visibilitychange", back);
  window.addEventListener("online", back);
  window.addEventListener(SCREEN_OPENED_EVENT, back);

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    document.removeEventListener("visibilitychange", back);
    window.removeEventListener("online", back);
    window.removeEventListener(SCREEN_OPENED_EVENT, back);
  };
}
