import { NextResponse } from "next/server";
import { z } from "zod";
import { getBusinessDate, hotelDateTime, hotelLocalDate, zonedDayBounds } from "@/lib/hms/business-date";
import { isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { buildCashupSummary, hotelDay, listCashups, reviewCashup, submitCashup } from "@/lib/hms/cashier/cashups";
import { isIsoDate } from "@/lib/hms/reports/dates";

/**
 * GET  /api/hotel/cashier/cashups?slug=&date=   the day's figures for the caller, their cash-ups and (for managers and Accounts) everyone's
 * POST /api/hotel/cashier/cashups               { action: submit, date, note } | { action: accept | return, id, note }
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = await requireCashier(url.searchParams.get("slug"), "cashier-reconciliation");
  if (isFailure(auth)) return auth;
  const info = await getBusinessDate(auth.service, auth.tenant.id);
  const d = url.searchParams.get("date");
  const date = isIsoDate(d) ? d : info.businessDate;
  const [mine, history, all, earlier] = await Promise.all([
    buildCashupSummary(auth.service, auth.tenant.id, info.timeZone, date, auth.user.id),
    listCashups(auth.service, auth.tenant.id, { cashierId: auth.seesAll ? null : auth.user.id }),
    auth.seesAll ? hotelDay(auth.service, auth.tenant.id, info.timeZone, date) : Promise.resolve(null),
    // A shift left open from an earlier day belongs to that day's cash-up, so say where it is.
    auth.service
      .schema("hotel")
      .from("cash_float_sessions")
      .select("opened_at")
      .eq("tenant_id", auth.tenant.id)
      .eq("opened_by", auth.user.id)
      .is("closed_at", null)
      .lt("opened_at", zonedDayBounds(date, info.timeZone).start)
      .order("opened_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  const openedAt = (earlier.data?.opened_at as string | undefined) ?? null;
  const openEarlier = openedAt ? { day: hotelLocalDate(new Date(openedAt), info.timeZone), at: hotelDateTime(openedAt, info.timeZone) } : null;
  return NextResponse.json({ date, businessDate: info.businessDate, mine, history, hotel: all, canReview: auth.canReview, openEarlier });
}

const Submit = z.object({ slug: z.string().min(1), action: z.literal("submit"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(300).optional() });
const Review = z.object({ slug: z.string().min(1), action: z.enum(["accept", "return"]), id: z.string().uuid(), note: z.string().max(300).optional() });

export async function POST(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, "cashier-reconciliation");
    if (isFailure(auth)) return auth;
    if (raw.action === "submit") {
      const body = Submit.parse(raw);
      const info = await getBusinessDate(auth.service, auth.tenant.id);
      const r = await submitCashup(auth, info.timeZone, body.date, body.note);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      return NextResponse.json({ ok: true, cashup: r.cashup });
    }
    const body = Review.parse(raw);
    const r = await reviewCashup(auth, body.id, body.action, body.note);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json({ ok: true, cashup: r.cashup });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier cashups POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
