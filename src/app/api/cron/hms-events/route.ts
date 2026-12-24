import { NextResponse } from "next/server";
import { EMAIL_SITE_URL } from "@/lib/mail/layout";
import { askForFeedback, emailPaymentReminder } from "@/lib/hms/events/customer";
import { eventsMissing, hotelDb } from "@/lib/hms/events/spaces";
import { runEventSweep, systemCtx } from "@/lib/hms/events/sweep";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * GET /api/cron/hms-events - run daily by Vercel Cron (see vercel.json). Releases held dates that ran
 * out, and sends the reminders for payments, final guest numbers, tasks and calls. Running it twice
 * sends nothing twice. Vercel sends "Authorization: Bearer <CRON_SECRET>"; anything else is refused.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = createServerSupabaseClient();
  const tenants = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await hotelDb(db).from("events").select("id,tenant_id").order("id").range(from, from + 999);
    if (error) return eventsMissing(error) ? NextResponse.json({ ok: true, skipped: "no events tables yet" }) : NextResponse.json({ error: error.message }, { status: 500 });
    for (const r of data ?? []) tenants.add(r.tenant_id as string);
    if ((data ?? []).length < 1000) break;
  }

  const totals: Record<string, number> = { hotels: 0, failed: 0, emails: 0, feedbackAsked: 0 };
  for (const tenantId of tenants) {
    try {
      const ctx = await systemCtx(db, tenantId);
      const done = await runEventSweep(db, tenantId, async (e, stage) => {
        if (await emailPaymentReminder(ctx, e, stage)) totals.emails! += 1;
      });
      for (const [key, n] of Object.entries(done)) totals[key] = (totals[key] ?? 0) + n;
      totals.feedbackAsked! += await askForFeedback(ctx, EMAIL_SITE_URL);
      totals.hotels! += 1;
    } catch (e) {
      totals.failed! += 1;
      console.error("[cron hms-events]", tenantId, e instanceof Error ? e.message : e);
    }
  }
  return NextResponse.json({ ok: true, ...totals });
}
