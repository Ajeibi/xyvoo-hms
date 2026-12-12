"use client";

import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { CONFIRM_METHOD_LABEL, FALLBACK_LABEL, type ConfirmMethod, type ConfirmState, type FallbackUsed } from "@/lib/hms/payment-confirmation-shared";

type Warning = {
  id: string;
  state: ConfirmState;
  amount: number;
  method: ConfirmMethod;
  reason: string | null;
  fallbackUsed: FallbackUsed | null;
  askedAt: string;
};

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/**
 * On a stay's bill (CP-9, CP-10): payments accounting hasn't confirmed yet, and payments it rejected that the
 * guest still has to pay again. Shows nothing when there are none, or before the database update has run.
 */
export function PaymentConfirmationBanner({ slug, reservationId, refreshKey }: { slug: string; reservationId: string; refreshKey?: unknown }) {
  const [warnings, setWarnings] = useState<Warning[]>([]);

  useEffect(() => {
    let stop = false;
    if (!reservationId) return;
    void (async () => {
      try {
        const res = await fetch(`/api/hotel/payment-confirmations?slug=${encodeURIComponent(slug)}&reservationId=${reservationId}`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { warnings?: Warning[] };
        if (!stop) setWarnings(json.warnings ?? []);
      } catch {
        /* offline: the saved bill shows without the banner */
      }
    })();
    return () => {
      stop = true;
    };
  }, [slug, reservationId, refreshKey]);

  if (!warnings.length) return null;
  const rejected = warnings.filter((w) => w.state === "rejected");
  const open = warnings.filter((w) => w.state !== "rejected");

  return (
    <div className="space-y-3">
      {rejected.length ? (
        <div role="alert" className="flex gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden />
          <div>
            <p className="font-semibold">Accounting rejected a payment on this stay</p>
            <ul className="mt-1 space-y-0.5">
              {rejected.map((w) => (
                <li key={w.id}>
                  {naira(w.amount)} {CONFIRM_METHOD_LABEL[w.method].toLowerCase()}
                  {w.reason ? `: ${w.reason}` : ""}
                </li>
              ))}
            </ul>
            <p className="mt-1">It was taken off the bill. Take the payment again before the guest checks out.</p>
          </div>
        </div>
      ) : null}
      {open.length ? (
        <div role="status" className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
          <div>
            <p className="font-semibold">Payment pending: accounting hasn&apos;t confirmed it yet</p>
            <ul className="mt-1 space-y-0.5">
              {open.map((w) => (
                <li key={w.id}>
                  {naira(w.amount)} {CONFIRM_METHOD_LABEL[w.method].toLowerCase()}
                  {w.fallbackUsed ? ` · ${FALLBACK_LABEL[w.fallbackUsed]}` : ""}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
