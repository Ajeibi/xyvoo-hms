"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastSuccess } from "@/lib/app-toast";

export function SendReportForm({ slug, department, initialNote, sent }: { slug: string; department: string; initialNote: string; sent: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState(initialNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = `report-note-${department}`;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/hotel/department-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, department, note }) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string } | null;
    setBusy(false);
    if (!res?.ok) return setError(data?.error ?? "Couldn't send the report. Try again.");
    toastSuccess("Sent to the general manager.");
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void send(e)} className="mt-4 space-y-3">
      <HmsAlert message={error} />
      <HmsField id={id} label="Note for the manager" optional hint="What went well, what went wrong, what you need.">
        <textarea id={id} rows={3} maxLength={1000} className={hmsInput} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} aria-describedby={`${id}-hint`} />
      </HmsField>
      <button type="submit" className={hmsButton.primary} disabled={busy}>
        {busy ? "Sending…" : sent ? "Send again with the latest figures" : "Send to the manager"}
      </button>
    </form>
  );
}
