"use client";

import { useState, useSyncExternalStore } from "react";
import { Check, KeyRound, Loader2 } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";

const noSubscription = () => () => {};

/** Where an owner, admin or head of department sets their own PIN for approving staff actions. */
/** `compact` stacks the fields for a narrow side column. */
export default function ApprovalPinCard({ slug, compact = false }: { slug: string; compact?: boolean }) {
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  // Before the page is ready a press would reload it and lose the PIN without a word, so the button waits.
  const ready = useSyncExternalStore(noSubscription, () => true, () => false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSaved(false);
    if (pin !== confirm) return setError("The two PINs don't match.");
    setSaving(true);
    try {
      const res = await fetch("/api/hotel/staff/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Unable to save the PIN.");
        toastError("PIN not saved", data.error || "Please try again.");
        return;
      }
      setPin("");
      setConfirm("");
      setSaved(true);
      toastSuccess("Approval PIN saved");
    } catch {
      setError("The connection dropped, so we can't tell if the PIN was saved. Save it again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <HmsCard
        id="approval-pin"
        title="My approval PIN"
        description={
          compact
            ? "Key it in to approve a void, a refund or a big discount. Your name goes on the record."
            : "When your staff need approval (a void, a refund, a big discount), you key in this PIN and your name goes on the record. Use 4 to 6 digits that nobody else uses."
        }
        icon={KeyRound}
        meaning="team"
      >
        <div className="space-y-4">
          <div className={`grid gap-4 ${compact ? "grid-cols-2" : "grid-cols-1 md:grid-cols-2"}`}>
            <HmsField id="approval-pin-new" label="New PIN" hint="4 to 6 digits.">
              <input id="approval-pin-new" type="password" inputMode="numeric" pattern="\d{4,6}" maxLength={6} autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className={hmsInput} required />
            </HmsField>
            <HmsField id="approval-pin-confirm" label="Confirm PIN">
              <input id="approval-pin-confirm" type="password" inputMode="numeric" pattern="\d{4,6}" maxLength={6} autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))} className={hmsInput} required />
            </HmsField>
          </div>
          <HmsAlert message={error} />
          {saved ? (
            <p role="status" className="flex items-center gap-2 text-sm font-medium text-emerald-700">
              <Check className="h-4 w-4" aria-hidden />
              PIN saved. You can use it now.
            </p>
          ) : null}
          <button type="submit" disabled={saving || !ready} aria-busy={saving} className={`${compact ? hmsButton.secondary : hmsButton.primary} ${compact ? "w-full" : ""}`}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {saving ? "Saving…" : "Save PIN"}
          </button>
        </div>
      </HmsCard>
    </form>
  );
}
