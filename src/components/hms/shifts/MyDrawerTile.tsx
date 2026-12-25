"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Landmark, PlayCircle } from "lucide-react";
import { fmt } from "@/components/hms/cashier/cashier-ui";
import { SHIFT_CHANGED_EVENT } from "@/components/hms/shifts/ShiftButton";
import { useOnReturn } from "@/components/hms/shifts/use-fresh-figures";

type ShiftState = {
  shift: { cash: { expected: number }; shift: { opened_at: string; desk_drawer: boolean } } | null;
  deskDrawerHolder: string | null;
  currency: string;
};

const POLL_MS = 60_000;

/**
 * "Cash in my drawer" at the top of the Front Desk: what should be in the person's drawer right now,
 * or a prompt to open their shift before they take a payment. Shows nothing if the person can't take payments.
 */
export function MyDrawerTile({ slug }: { slug: string }) {
  const [state, setState] = useState<ShiftState | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hotel/cashier/shift?slug=${encodeURIComponent(slug)}&place=desk`);
      if (!res.ok) return;
      setState((await res.json()) as ShiftState);
    } catch {
      /* Try again on the next poll. */
    }
  }, [slug]);

  useEffect(() => {
    void load();
    const on = () => void load();
    const t = window.setInterval(on, POLL_MS);
    window.addEventListener(SHIFT_CHANGED_EVENT, on);
    return () => {
      window.clearInterval(t);
      window.removeEventListener(SHIFT_CHANGED_EVENT, on);
    };
  }, [load]);
  useOnReturn(() => void load());

  if (!state) return null;
  const href = `/hms/${slug}/frontdesk/shift`;

  if (state.shift) {
    return (
      <Link href={href} className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 hover:bg-emerald-100">
        <Landmark className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden />
        <span className="flex-1">
          <span className="block text-xs font-medium uppercase tracking-wide text-emerald-800">Cash in my drawer{state.shift.shift.desk_drawer ? " (the desk's shared drawer)" : ""}</span>
          <span className="text-lg font-bold tabular-nums">{fmt(state.shift.cash.expected, state.currency)}</span>
          <span className="ml-2 text-emerald-800">expected right now</span>
        </span>
        <span className="font-medium underline">My shift</span>
      </Link>
    );
  }
  if (state.deskDrawerHolder) {
    return (
      <Link href={href} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800 hover:bg-slate-100">
        <Landmark className="h-5 w-5 shrink-0 text-slate-600" aria-hidden />
        <span className="flex-1">{state.deskDrawerHolder} has the desk&apos;s shared drawer open. Payments you take go into it.</span>
      </Link>
    );
  }
  return (
    <Link href={href} className="flex items-center gap-3 rounded-2xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 hover:bg-amber-100">
      <PlayCircle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden />
      <span className="flex-1 font-medium">Your shift isn&apos;t open. Open it with your float before you take a payment.</span>
      <span className="font-semibold underline">Open my shift</span>
    </Link>
  );
}
