"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Banknote } from "lucide-react";
import { HmsAlert, HmsCard, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastSuccess } from "@/lib/app-toast";

/**
 * "Cash only (no room charges)" for a stay, shown next to its credit limit (room service plan,
 * RS-8). On: the guest can't charge room-service orders to the room and pays on delivery.
 * Switching it back off needs a manager's PIN for staff who aren't admins.
 */
export function CashOnlySwitch({ slug, reservationId, editable }: { slug: string; reservationId: string; editable: boolean }) {
  const ids = useId();
  const [cashOnly, setCashOnly] = useState<boolean | null>(null);
  const [needsPin, setNeedsPin] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hotel/folio/cash-only?slug=${encodeURIComponent(slug)}&reservationId=${reservationId}`);
      const data = await res.json().catch(() => ({}));
      setCashOnly(res.ok && data.available ? data.cashOnly === true : null);
    } catch {
      setCashOnly(null);
    }
  }, [slug, reservationId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (cashOnly === null) return null;

  const save = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/hotel/folio/cash-only", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, reservationId, cashOnly: next, managerPin: pin.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.needsPin) setNeedsPin(true);
        setError(data.error ?? "That didn't save.");
        return;
      }
      setCashOnly(next);
      setNeedsPin(false);
      setPin("");
      toastSuccess(next ? "Cash only: no room charges" : "Room charges allowed again");
    } catch {
      setError("Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <HmsCard
      id="folio-cash-only"
      icon={Banknote}
      meaning="money"
      title="Cash only (no room charges)"
      description="When on, the guest pays for room-service orders on delivery and can't charge them to the room."
    >
      <div className="space-y-3 text-sm">
        <label className="flex items-center gap-3 font-medium text-slate-800">
          <input
            type="checkbox"
            role="switch"
            aria-checked={cashOnly}
            checked={cashOnly}
            disabled={!editable || busy}
            onChange={(e) => void save(e.target.checked)}
            className="h-5 w-5 rounded border-slate-300"
          />
          {cashOnly ? "On: this stay pays as it goes" : "Off: room charges allowed, up to the credit limit"}
        </label>
        {needsPin ? (
          <div className="space-y-2">
            <label htmlFor={`${ids}-pin`} className="block font-medium text-slate-800">
              Manager PIN
            </label>
            <input id={`${ids}-pin`} type="password" inputMode="numeric" autoComplete="off" className={`${hmsInput} max-w-48`} value={pin} onChange={(e) => setPin(e.target.value)} />
            <button type="button" className={hmsButton.primary} disabled={busy || !pin.trim()} onClick={() => void save(false)}>
              Allow room charges
            </button>
          </div>
        ) : null}
        {error ? <HmsAlert message={error} /> : null}
      </div>
    </HmsCard>
  );
}
