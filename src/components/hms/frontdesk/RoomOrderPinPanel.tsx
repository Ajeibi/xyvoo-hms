"use client";

import { useState } from "react";
import { KeyRound, Loader2, Mail } from "lucide-react";
import { HmsAlert, hmsButton } from "@/components/hms/hms-ui";
import { toastSuccess } from "@/lib/app-toast";

/**
 * Shown once, straight after check-in (room service plan, RS-8): the stay's 4-digit PIN for
 * ordering from the room (write it on the key-card sleeve) and a button that emails the guest
 * their "My stay" link. Neither can be shown again; a new check-in makes new ones.
 */
export function RoomOrderPinPanel({
  slug,
  reservationId,
  pin,
  linkToken,
}: {
  slug: string;
  reservationId: string;
  pin: string;
  linkToken: string | null;
}) {
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (!linkToken) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/hotel/frontdesk/room-orders/send-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, reservationId, linkToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "The link didn't send. Try again.");
        return;
      }
      setSentTo(data.to ?? "the guest");
      toastSuccess("My-stay link sent", data.to);
    } catch {
      setError("Check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-labelledby="room-order-pin-title" className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-slate-800">
      <h3 id="room-order-pin-title" className="flex items-center gap-2 font-semibold text-slate-900">
        <KeyRound className="h-4 w-4 text-sky-700" aria-hidden />
        Room service PIN
      </h3>
      <p className="mt-1">
        Write it on the key-card sleeve. With the room number and their surname, it lets the guest order food to the room.
      </p>
      <p className="mt-2 font-mono text-3xl font-bold tracking-[0.4em] text-slate-900" aria-label={`PIN ${pin.split("").join(" ")}`}>
        {pin}
      </p>
      <p className="mt-1 text-xs text-slate-600">Shown only now. Checking the guest in again makes a new one.</p>
      {linkToken ? (
        <div className="mt-3">
          <button type="button" className={hmsButton.secondary} disabled={sending || Boolean(sentTo)} onClick={() => void send()}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Mail className="h-4 w-4 text-slate-600" aria-hidden />}
            {sentTo ? "My-stay link sent" : "Send My-stay link"}
          </button>
          <p className="mt-1 text-xs text-slate-600" aria-live="polite">
            {sentTo ? `Emailed to ${sentTo}.` : "Emails the guest a link that opens the room-service menu, already signed in to their room."}
          </p>
        </div>
      ) : null}
      {error ? <HmsAlert message={error} /> : null}
    </section>
  );
}
