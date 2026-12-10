"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { LogOut } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { RC_CHECK_OUT_MAX_AGE_HOURS, RC_STAY_KINDS } from "@/lib/hms/pwa/offline/reception-actions";

export function FrontDeskCheckoutButton({
  slug,
  reservationId,
  roomCode,
}: {
  slug: string;
  reservationId: string;
  roomCode: string;
}) {
  const router = useRouter();
  const mutate = useHmsMutate(slug);
  const [busy, setBusy] = useState(false);

  const handleCheckout = async () => {
    if (!confirm(`Check out guest from room ${roomCode}?`)) return;
    setBusy(true);
    try {
      const r = await mutate({
        endpoint: "/api/hotel/frontdesk/checkout",
        kind: RC_STAY_KINDS.checkOut,
        label: `Check out room ${roomCode}`,
        recordKey: `rc-stay:${reservationId}`,
        maxAgeHours: RC_CHECK_OUT_MAX_AGE_HOURS,
        payload: { reservationId, roomCode },
      });
      if (r.kind === "refused") {
        toastError("Checkout failed", r.message || "Try again.");
      } else {
        if (r.kind === "queued") toastSuccess(`Room ${roomCode} check-out kept on this device`, "It is sent when the connection is back. Not synced yet.");
        else if (r.outcome === "needs_attention" && r.message) toastError("Check-out needs a look", r.message);
        else toastSuccess(`Room ${roomCode} checked out`);
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button type="button" disabled={busy} onClick={() => void handleCheckout()}>
      <LogOut className="h-4 w-4" />
      Check out
    </Button>
  );
}
