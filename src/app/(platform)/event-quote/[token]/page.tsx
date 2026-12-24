import type { Metadata } from "next";
import { PaperHead, QuoteBody } from "@/components/hms/events/EventPaper";
import { QuoteAnswer } from "@/components/hms/events/PublicEvent";
import { publicQuote, type PublicQuote } from "@/lib/hms/events/customer";
import { EventError } from "@/lib/hms/events/spaces";
import { formatDay, formatMoment } from "@/lib/hms/events/shared";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Your event quote", robots: { index: false, follow: false }, referrer: "no-referrer" };

function stateText(q: PublicQuote): string | null {
  if (q.state === "accepted") return `Accepted by ${q.acceptedName}${q.acceptedAt ? ` on ${formatMoment(q.acceptedAt, q.timeZone)}` : ""}. Contact the hotel to make your first payment.`;
  if (q.state === "declined") return "You said no to this quote. Contact the hotel if you change your mind.";
  if (q.state === "expired") return "This quote is out of date. Ask the hotel for a new one.";
  if (q.state === "replaced" || q.state === "changed") return "The hotel has changed this booking. Ask them for the new quote.";
  return q.canAnswer ? null : "This quote can't be answered online any more. Contact the hotel.";
}

/** The quote a customer opens from the hotel's link: read it, sign it, or say no. */
export default async function EventQuotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let q: PublicQuote;
  try {
    q = await publicQuote(createServerSupabaseClient(), token);
  } catch (e) {
    if (!(e instanceof EventError)) throw e;
    return <main className="mx-auto max-w-xl px-4 py-24 text-center"><h1 className="text-xl font-semibold text-slate-900">We can&apos;t open this quote</h1><p className="mt-2 text-slate-700">{e.message}</p></main>;
  }
  const said = stateText(q);
  return (
    <main className="min-h-screen bg-slate-100 px-3 py-6 text-slate-900 sm:py-10 print:bg-white print:p-0">
      <article className="mx-auto max-w-3xl rounded-2xl bg-white p-5 shadow-sm sm:p-10 print:p-0 print:shadow-none">
        <PaperHead hotel={q.hotel} title="Quote" code={`${q.code}, version ${q.version}`} note={`Good until ${formatDay(q.validUntil)}`} />
        {said ? <p role="status" className="mt-4 rounded-xl bg-slate-100 p-3 text-sm font-medium">{said}</p> : null}
        <QuoteBody s={q.snapshot} timeZone={q.timeZone} />
        {q.canAnswer ? <section className="mt-8 border-t border-slate-300 pt-6 print:hidden"><QuoteAnswer token={token} name={q.snapshot.customerName} code={q.code} /></section> : null}
      </article>
    </main>
  );
}
