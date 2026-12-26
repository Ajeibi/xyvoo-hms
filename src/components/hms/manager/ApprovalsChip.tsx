"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShieldCheck } from "lucide-react";

const POLL_MS = 120_000;
/** Sent on the window after a decision, so the count is right at once. */
export const APPROVALS_CHANGED = "hms:approvals-changed";

/** Header chip for the general manager: how many things wait for their approval. */
export function ApprovalsChip({ slug }: { slug: string }) {
  const pathname = usePathname();
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    let stop = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      fetch(`/api/hotel/approvals?slug=${encodeURIComponent(slug)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!stop && typeof d?.waiting === "number") setWaiting(d.waiting);
        })
        .catch(() => {});
    };
    load();
    const t = window.setInterval(load, POLL_MS);
    window.addEventListener(APPROVALS_CHANGED, load);
    return () => {
      stop = true;
      window.clearInterval(t);
      window.removeEventListener(APPROVALS_CHANGED, load);
    };
  }, [slug, pathname]);

  if (waiting === 0) return null;
  return (
    <Link
      href={`/hms/${slug}/approvals`}
      aria-label={`${waiting} waiting for your approval`}
      data-testid="approvals-chip"
      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-blue-300 bg-blue-50 px-2 sm:px-3 text-xs font-semibold text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
    >
      <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
      <span className="max-sm:hidden">To approve ({waiting})</span>
      <span className="sm:hidden">{waiting}</span>
    </Link>
  );
}
