"use client";

import { useEffect, useState } from "react";
import { EVENT_TYPES, EVENT_TYPE_LABEL } from "@/lib/hms/events/shared";

const input = "mt-1 block w-full rounded-lg border border-[var(--ro-field)] bg-[var(--ro-surface)] px-3 py-2.5 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ro-accent)]";

async function ask(body: object): Promise<{ error?: string; free?: boolean; code?: string }> {
  try {
    const res = await fetch("/api/public/event-enquiry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const a = (await res.json().catch(() => ({}))) as { error?: string; free?: boolean; code?: string };
    return res.ok ? a : { error: a.error ?? "Something went wrong. Try again." };
  } catch {
    return { error: "No connection. Check your internet and try again." };
  }
}

export function EnquiryForm({ halls }: { halls: { id: string; name: string }[] }) {
  const [f, setF] = useState({ name: "", phone: "", email: "", company: "", eventType: "wedding" as (typeof EVENT_TYPES)[number], guests: "", hallId: halls.length === 1 ? halls[0]!.id : "", date: "", startTime: "10:00", endTime: "16:00", message: "", website: "" });
  const [free, setFree] = useState<{ key: string; free: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [today] = useState(() => new Date().toLocaleDateString("en-CA"));
  const key = f.hallId && f.date >= today ? `${f.hallId}|${f.date}` : "";

  // Says whether the day looks free, a moment after both boxes are filled.
  useEffect(() => {
    if (!key) return;
    let live = true;
    const [hallId, date] = key.split("|");
    const id = window.setTimeout(async () => {
      const a = await ask({ action: "free", hallId, date });
      if (live && typeof a.free === "boolean") setFree({ key, free: a.free });
    }, 400);
    return () => { live = false; window.clearTimeout(id); };
  }, [key]);

  const text = (name: "name" | "phone" | "email" | "company" | "date" | "startTime" | "endTime" | "guests", label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-sm font-medium">{label}{props.required ? "" : " (optional)"}<input name={name} maxLength={120} value={f[name]} onChange={(e) => setF({ ...f, [name]: e.target.value })} className={input} {...props} /></label>
  );

  if (code !== null) return <p role="status" className="rounded-lg bg-[var(--ro-sand)] p-5 text-lg font-medium">Thank you. The hotel has your request{code ? ` (${code})` : ""} and will call you.</p>;
  return (
    <form className="grid max-w-3xl gap-4 sm:grid-cols-2" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      const a = await ask({ ...f, guests: Number(f.guests), hallId: f.hallId || null });
      setBusy(false);
      if (a.error) setError(a.error);
      else setCode(a.code ?? "");
    }}>
      {text("name", "Your name", { required: true, autoComplete: "name" })}
      {text("phone", "Phone number", { required: true, type: "tel", autoComplete: "tel", maxLength: 40 })}
      {text("email", "Email", { type: "email", autoComplete: "email" })}
      {text("company", "Company or group", { autoComplete: "organization" })}
      <label className="block text-sm font-medium">Type of event<select value={f.eventType} onChange={(e) => setF({ ...f, eventType: e.target.value as typeof f.eventType })} className={input}>{EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}</select></label>
      {text("guests", "Number of guests", { required: true, type: "number", min: 1, inputMode: "numeric" })}
      <label className="block text-sm font-medium">Hall<select value={f.hallId} onChange={(e) => setF({ ...f, hallId: e.target.value })} className={input}><option value="">Not sure yet</option>{halls.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
      <div>
        {text("date", "Date", { required: true, type: "date", min: today })}
        <p aria-live="polite" className="mt-1 min-h-5 text-sm font-medium">{key && free?.key === key ? (free.free ? "The hall looks free on this day." : "The hall is already busy on this day. Ask anyway, or try another date.") : ""}</p>
      </div>
      {text("startTime", "Starts", { required: true, type: "time" })}
      {text("endTime", "Ends", { required: true, type: "time" })}
      <label className="block text-sm font-medium sm:col-span-2">Anything else? (optional)<textarea rows={4} maxLength={2000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} className={input} /></label>
      <div aria-hidden className="absolute -left-[9999px]"><label>Leave this empty<input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></label></div>
      {error ? <p role="alert" className="text-sm font-medium text-red-700 sm:col-span-2">{error}</p> : null}
      <div className="sm:col-span-2"><button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-[var(--ro-accent)] px-6 py-3 text-base font-semibold text-white hover:bg-[var(--ro-accent-hover)] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ro-accent)] focus-visible:ring-offset-2">{busy ? "Sending…" : "Send"}</button></div>
    </form>
  );
}
