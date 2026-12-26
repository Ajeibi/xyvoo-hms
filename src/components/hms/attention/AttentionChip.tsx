"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";

const POLL_MS = 120_000;

/**
 * Header chip: how many "Needs attention" items this person has open (offline plan OF-5). Shown only with the
 * offline app on and at least one open item; checked again after every sync and every two minutes.
 */
export function AttentionChip({ slug }: { slug: string }) {
  const { state } = useOffline();
  const pathname = usePathname();
  const [open, setOpen] = useState(0);
  const enabled = state.ready && state.online;

  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const load = () =>
      fetch(`/api/hotel/attention?slug=${encodeURIComponent(slug)}&count=1`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!stop && d && typeof d.open === "number") setOpen(d.open);
        })
        .catch(() => {});
    void load();
    const t = window.setInterval(load, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [enabled, slug, state.lastSyncAt, pathname]);

  if (!state.ready || open === 0) return null;
  return (
    <Link
      href={`/hms/${slug}/needs-attention`}
      aria-label={`${open} ${open === 1 ? "change needs" : "changes need"} attention`}
      data-testid="attention-chip"
      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2 sm:px-3 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
    >
      <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
      <span className="max-sm:hidden">Needs attention ({open})</span>
      <span className="sm:hidden">{open}</span>
    </Link>
  );
}
