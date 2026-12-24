import { NextResponse } from "next/server";
import { z } from "zod";
import { bodyOf, eventProblem, zName, zText } from "@/lib/hms/events/api";
import { answerQuote, saveFeedback } from "@/lib/hms/events/customer";
import { decodeSignature } from "@/lib/hms/online-checkin";
import { clientIp, rateLimitShared } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** POST /api/public/event-quote - the customer answers a quote or says how the event went. The signed link is their only key. */
const token = z.string().min(20).max(400);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), token, name: zName("your full name"), signature: z.string().max(600_000).nullable().default(null) }),
  z.object({ action: z.literal("decline"), token }),
  z.object({ action: z.literal("feedback"), token, rating: z.number().int().min(1, "Choose a rating.").max(5), comment: zText(2000) }),
]);

export async function POST(req: Request) {
  const limit = await rateLimitShared(`event-quote:${clientIp(req)}`, 20, 10 * 60 * 1000);
  if (!limit.ok) return NextResponse.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  try {
    const p = Body.parse(await bodyOf(req));
    const db = createServerSupabaseClient();
    if (p.action === "feedback") await saveFeedback(db, p.token, { rating: p.rating, comment: p.comment });
    else {
      if (p.action === "accept" && !decodeSignature(p.signature)) return NextResponse.json({ error: "Please sign in the box." }, { status: 400 });
      await answerQuote(db, p.token, { answer: p.action, name: p.action === "accept" ? p.name : "", signature: p.action === "accept" ? p.signature : null });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return eventProblem(e);
  }
}
