"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsCard } from "@/components/hms/hms-ui";

/** Manager switch: one shared drawer for the whole front desk, or one drawer per person. */
export function SharedDrawerSetting({ slug, initial }: { slug: string; initial: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(next: boolean) {
    setBusy(true);
    setError("");
    const res = await fetch("/api/hotel/shifts/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, sharedDeskDrawer: next }) });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Couldn't save the setting.");
      return;
    }
    setOn(next);
    router.refresh();
  }

  return (
    <HmsCard title="How the desk drawer works" description="Managers only. Applies to everyone at the front desk.">
      <HmsAlert message={error} />
      <label className="flex items-start gap-3 text-sm text-slate-800">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={on} disabled={busy} onChange={(e) => save(e.target.checked)} />
        <span>
          <span className="font-medium text-slate-900">Shared drawer at the desk</span>
          <span className="block text-slate-600">
            {on
              ? "One drawer for the desk. Whoever opens it holds it; payments from colleagues without their own shift go into it. At shift change the holder counts it and ends their shift, and the next person takes over the float."
              : "Each person opens their own shift with their own float, and only their payments count towards it."}
          </span>
        </span>
      </label>
    </HmsCard>
  );
}
