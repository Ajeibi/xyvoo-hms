import type { Metadata } from "next";
import { FeedbackForm } from "@/components/hms/events/PublicEvent";
import { feedbackPage } from "@/lib/hms/events/customer";
import { EventError } from "@/lib/hms/events/spaces";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "How was your event?", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function EventFeedbackPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let title = "We can't open this page";
  let message = "";
  let form = false;
  let hotel = "";
  try {
    const p = await feedbackPage(createServerSupabaseClient(), token);
    hotel = p.hotel;
    title = `How was ${p.title}?`;
    if (p.done) message = "Thank you. You have already told us.";
    else form = true;
  } catch (e) {
    if (!(e instanceof EventError)) throw e;
    message = e.message;
  }
  return (
    <main className="mx-auto min-h-screen w-full max-w-xl px-4 py-10 text-slate-900">
      {hotel ? <p className="text-sm font-medium text-slate-600">{hotel}</p> : null}
      <h1 className="mb-6 text-2xl font-semibold">{title}</h1>
      {form ? <FeedbackForm token={token} /> : <p>{message}</p>}
    </main>
  );
}
