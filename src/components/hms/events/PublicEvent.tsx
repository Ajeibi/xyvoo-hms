"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SignaturePad } from "@/components/hms/SignaturePad";

/* What a customer does on a link the hotel sent. No account, no hotel menus. */

const input = "mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600";
const main = "min-h-11 rounded-xl bg-slate-900 px-5 py-2.5 text-base font-semibold text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2";

async function send(body: object): Promise<string | null> {
  try {
    const res = await fetch("/api/public/event-quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok && !answer.error ? null : (answer.error ?? "Something went wrong. Try again.");
  } catch {
    return "No connection. Check your internet and try again.";
  }
}

export function QuoteAnswer({ token, name: known, code }: { token: string; name: string; code: string }) {
  const router = useRouter();
  const [name, setName] = useState(known);
  const [signature, setSignature] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(body: object) {
    setBusy(true);
    const problem = await send({ token, ...body });
    setBusy(false);
    setError(problem);
    if (!problem) router.refresh();
  }
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void go({ action: "accept", name, signature }); }}>
      <h2 className="text-lg font-semibold">Accept this quote</h2>
      <label className="block text-sm font-medium">Your name<input required maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={input} /></label>
      <SignaturePad label="Sign with your finger or mouse" onChange={setSignature} />
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>I agree to the quote, the payments and the cancellation terms above.</span></label>
      {error ? <p role="alert" className="text-sm font-medium text-red-700">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={main} disabled={busy || !agreed || !signature || !name.trim()}>{busy ? "Sending…" : "Accept the quote"}</button>
        {asking ? <span className="flex flex-wrap items-center gap-2 text-sm">Say no to {code}?<button type="button" disabled={busy} className="min-h-11 px-2 font-semibold text-red-700 underline" onClick={() => void go({ action: "decline" })}>Yes, decline it</button><button type="button" className="min-h-11 px-2 underline" onClick={() => setAsking(false)}>Go back</button></span> : <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => setAsking(true)}>No, thank you</button>}
      </div>
      <p className="text-sm text-slate-600">Accepting does not take any money. The date is yours once the hotel has your first payment.</p>
    </form>
  );
}

const WORDS = ["", "Very bad", "Bad", "Okay", "Good", "Very good"];

export function FeedbackForm({ token }: { token: string }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (done) return <p role="status" className="text-lg font-semibold">Thank you. The hotel will read it.</p>;
  return (
    <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const problem = await send({ action: "feedback", token, rating, comment }); setBusy(false); setError(problem); setDone(!problem); }}>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">How was it?</legend>
        <div className="flex flex-wrap gap-2">{[1, 2, 3, 4, 5].map((n) => <label key={n} className={`cursor-pointer rounded-xl border px-4 py-3 text-sm font-medium focus-within:ring-2 focus-within:ring-sky-600 ${rating === n ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white"}`}><input type="radio" name="rating" value={n} checked={rating === n} onChange={() => setRating(n)} className="sr-only" />{WORDS[n]}</label>)}</div>
      </fieldset>
      <label className="block text-sm font-medium">Anything you want to tell us? (optional)<textarea rows={4} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} className={input} /></label>
      {error ? <p role="alert" className="text-sm font-medium text-red-700">{error}</p> : null}
      <button type="submit" className={main} disabled={busy || !rating}>{busy ? "Sending…" : "Send"}</button>
    </form>
  );
}
