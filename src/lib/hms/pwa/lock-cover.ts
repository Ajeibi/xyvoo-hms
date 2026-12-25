/*
 * A saved copy made before the screen was locked shows its figures as soon as it is drawn, while the lock itself
 * waits for the page's scripts. This runs in between: it covers the page until the lock is up, or until the
 * scripts find it isn't locked after all. The rule is lockCovers in device-lock.ts; keep the two the same.
 */

/** Goes right after the marker the hotel layout renders, before anything worth hiding. */
export const LOCK_COVER_SCRIPT = `(function(){try{var m=document.querySelector("[data-hms-page-user]");if(!m||m.dataset.hmsLocked)return;var at=/^locked:(\\d+)$/.exec(localStorage.getItem("hms-lock:"+m.dataset.hmsSlug.toLowerCase())||"");if(at&&!(Number(m.dataset.hmsAsOf)>Number(at[1])))document.documentElement.dataset.hmsLockCover="1"}catch(e){}})()`;

export const LOCK_COVER_STYLE = `html[data-hms-lock-cover] body{visibility:hidden}html[data-hms-lock-cover]::before{content:"Screen locked. If this stays, reload the page.";position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:1rem;text-align:center;background:#0f172a;color:#fff;font:500 1rem system-ui,sans-serif}`;

export function liftLockCover() {
  delete document.documentElement.dataset.hmsLockCover;
}
