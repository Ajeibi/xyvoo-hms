"use client";

import { useEffect, useState } from "react";
import { LifeBuoy, LogOut } from "lucide-react";

/**
 * Shown inside a hotel or store while a XYVOO staff member is in it as support: whose account
 * this is, when access ends, and a button to leave. Fixed to the bottom so it never shifts the page.
 */
/**
 * The dashboard tour (driver.js) sets `pointer-events: none !important` on everything but itself.
 * Only an inline !important beats that, and React's style prop can't express one, so it is set here.
 */
function keepClickable(el: HTMLElement | null) {
  el?.style.setProperty("pointer-events", "auto", "important");
}

export default function SupportBanner({ tenantName, until, product }: { tenantName: string; until: string; product: "hotel" | "store" }) {
  const [leaving, setLeaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const minutesLeft = Math.max(0, Math.ceil((new Date(until).getTime() - now) / 60_000));

  const leave = async () => {
    setLeaving(true);
    try {
      await fetch("/api/platform/support/end", { method: "POST" });
    } finally {
      window.location.assign("/admin/tenants");
    }
  };

  return (
    <div
      role="status"
      ref={keepClickable}
      // Above everything, including the dashboard tour, whose popover sits at z-index 1e9.
      style={{ zIndex: 2147483000 }}
      className="fixed inset-x-3 bottom-3 mx-auto flex max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-sm text-amber-950 shadow-xl backdrop-blur sm:inset-x-6"
    >
      <LifeBuoy className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">XYVOO support</span> in {tenantName}&apos;s {product === "hotel" ? "HMS" : "store"}. Everything you do is logged under your
        name. {minutesLeft > 0 ? `Access ends in ${minutesLeft} min.` : "Access has ended."}
      </p>
      <button
        type="button"
        onClick={leave}
        disabled={leaving}
        ref={keepClickable}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-950 disabled:opacity-60"
      >
        <LogOut className="h-3.5 w-3.5" aria-hidden />
        {leaving ? "Leaving…" : "End support"}
      </button>
    </div>
  );
}
