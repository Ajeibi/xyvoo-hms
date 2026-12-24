import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { detailsPanel } from "@/lib/mail/layout";
import { sendBrandedEmail } from "@/lib/mail/mailtrap";
import { EventError, check, hotelDb, loadHalls, occupiedHalls } from "@/lib/hms/events/spaces";
import { acceptQuote, createEvent, declineQuote, fingerprintOf, getEvent, logEvent, patchEvent, todayFor, type EventCtx } from "@/lib/hms/events/bookings";
import { eventMoney, loadEvents, type EventDetail, type EventRecord, type QuoteSnapshot } from "@/lib/hms/events/load";
import { addDays, formatWhen, localToIso, nairaEvent, quoteState, type Layout } from "@/lib/hms/events/shared";
import { systemCtx } from "@/lib/hms/events/sweep";

/* What the customer sees and does without an account: the quote, the enquiry form, reminders and feedback. Cloud only. */

// ---------------------------------------------------------------- signed links

type LinkKind = "quote" | "feedback";
function sign(kind: LinkKind, payload: string) {
  const key = process.env.HMS_LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("No secret to sign event links with.");
  return createHmac("sha256", `hms-event-${kind}-link:${key}`).update(payload).digest("base64url");
}
export function signEventLink(kind: LinkKind, tenantId: string, id: string, days = 60, now = Date.now()): string {
  const payload = Buffer.from(`${tenantId}.${id}.${Math.floor(now / 1000) + days * 86_400}`).toString("base64url");
  return `${payload}.${sign(kind, payload)}`;
}
export function verifyEventLink(kind: LinkKind, token: string, now = Date.now()): { tenantId: string; id: string } | null {
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(kind, payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const [tenantId, id, exp] = Buffer.from(payload, "base64url").toString().split(".");
  if (!tenantId || !id || !(Number(exp) * 1000 > now)) return null;
  return { tenantId, id };
}

export async function hotelOf(db: SupabaseClient, tenantId: string) {
  const [tenant, site] = await Promise.all([
    db.from("tenants").select("name,display_name,logo_url,pricing_setup").eq("id", tenantId).maybeSingle(),
    hotelDb(db).from("sites").select("reservations_email").eq("tenant_id", tenantId).maybeSingle(),
  ]);
  check(tenant.error);
  const t = tenant.data as { name: string | null; display_name: string | null; logo_url: string | null; pricing_setup: unknown } | null;
  if (!t) throw new EventError("This link doesn't work.", 404);
  return { name: t.display_name?.trim() || t.name?.trim() || "The hotel", logoUrl: t.logo_url, currency: normalizePricingSetup(t.pricing_setup).currency, replyTo: (site.data as { reservations_email: string | null } | null)?.reservations_email ?? null };
}

// ---------------------------------------------------------------- quote

export type PublicQuote = {
  hotel: { name: string; logoUrl: string | null; currency: string }; timeZone: string; code: string; version: number; validUntil: string; snapshot: Omit<QuoteSnapshot, "fingerprint">;
  state: ReturnType<typeof quoteState>; acceptedName: string | null; acceptedAt: string | null; canAnswer: boolean; paid: number;
};

async function openQuote(db: SupabaseClient, token: string): Promise<{ ctx: EventCtx; e: EventDetail; quoteId: string }> {
  const link = verifyEventLink("quote", token);
  if (!link) throw new EventError("This link has run out. Ask the hotel for a new one.", 404);
  const { data, error } = await hotelDb(db).from("event_quotes").select("event_id").eq("tenant_id", link.tenantId).eq("id", link.id).maybeSingle();
  check(error);
  if (!data) throw new EventError("This quote was not found. Ask the hotel for a new link.", 404);
  const ctx = await systemCtx(db, link.tenantId);
  return { ctx, e: await getEvent(ctx, (data as { event_id: string }).event_id), quoteId: link.id };
}

export async function publicQuote(db: SupabaseClient, token: string): Promise<PublicQuote> {
  const { ctx, e, quoteId } = await openQuote(db, token);
  const q = e.quotes.find((x) => x.id === quoteId)!;
  const hotel = await hotelOf(db, ctx.tenantId);
  const { fingerprint, ...snapshot } = q.snapshot;
  const today = todayFor(ctx);
  const state = quoteState({ status: q.status, validUntil: q.validUntil, fingerprint }, { today, fingerprint: fingerprintOf(e) });
  return {
    hotel: { name: hotel.name, logoUrl: hotel.logoUrl, currency: hotel.currency }, timeZone: ctx.timeZone, code: e.code, version: q.version, validUntil: q.validUntil, snapshot, state,
    acceptedName: q.acceptedName, acceptedAt: q.acceptedAt, canAnswer: state === "open" && (e.stage === "enquiry" || e.stage === "quoted" || e.stage === "confirmed"), paid: eventMoney(e, today).paid,
  };
}

export async function answerQuote(db: SupabaseClient, token: string, p: { answer: "accept" | "decline"; name: string; signature: string | null }): Promise<void> {
  const { ctx, e, quoteId } = await openQuote(db, token);
  if (p.answer === "accept") {
    try {
      await acceptQuote(ctx, e.id, { quoteId, name: p.name, how: "online", signature: p.signature });
    } catch (err) {
      // The customer is not told whose booking is in the way, only that the date is gone.
      if (err instanceof EventError && err.extra.code === "hall_taken") throw new EventError("Sorry, this date has just been taken. Please call the hotel to choose another.", 409);
      throw err;
    }
    return;
  }
  await declineQuote(ctx, e.id, quoteId);
  await sendAlert({ tenantId: ctx.tenantId, type: "event_follow_up", title: `${e.code} quote declined`, body: `${e.customerName} said no to the quote for ${e.title}. Call to ask what would change their mind.`, entityType: "event", entityId: e.id, toUserId: e.ownerUserId });
}

export async function quoteLink(ctx: EventCtx, eventId: string, quoteId: string, origin: string): Promise<string> {
  const e = await getEvent(ctx, eventId);
  if (!e.quotes.some((q) => q.id === quoteId)) throw new EventError("That quote was not found.", 404);
  return `${origin}/event-quote/${signEventLink("quote", ctx.tenantId, quoteId)}`;
}

export async function emailQuote(ctx: EventCtx, eventId: string, quoteId: string, origin: string): Promise<void> {
  const e = await getEvent(ctx, eventId);
  const q = e.quotes.find((x) => x.id === quoteId);
  if (!q) throw new EventError("That quote was not found.", 404);
  if (!e.email) throw new EventError("Add the customer's email first.");
  const [hotel, link] = [await hotelOf(ctx.db, ctx.tenantId), await quoteLink(ctx, eventId, quoteId, origin)];
  const when = e.startsAt && e.endsAt ? formatWhen(e.startsAt, e.endsAt, ctx.timeZone) : "";
  const intro = `Hello ${e.customerName}, here is the quote from ${hotel.name} for ${e.title}. It is good until ${q.validUntil}.`;
  await sendBrandedEmail({
    to: e.email, subject: `Your quote for ${e.title} at ${hotel.name}`, replyTo: hotel.replyTo,
    text: `${intro}\n\nTotal: ${nairaEvent(q.total)}\n${when}\n\nSee it and answer here: ${link}`,
    layout: {
      preheader: `${nairaEvent(q.total)}, good until ${q.validUntil}.`, title: `Your quote for ${e.title}`, intro,
      body: detailsPanel([...(when ? [{ label: "When", value: when }] : []), { label: "Guests", value: String(q.snapshot.guests) }, { label: "Total", value: nairaEvent(q.total) }]),
      buttons: [{ label: "See the quote", href: link }], footerNote: `You are getting this because you asked ${hotel.name} about an event.`,
    },
  });
  await logEvent(ctx, e, { action: "quote_emailed", detail: `Quote ${q.version} emailed to ${e.email}.` });
}

// ---------------------------------------------------------------- payment reminders

export async function emailPaymentReminder(ctx: EventCtx, e: EventRecord, stage: { label: string; dueOn: string | null; left: number; late: boolean }): Promise<boolean> {
  if (!e.email) return false;
  const hotel = await hotelOf(ctx.db, ctx.tenantId);
  const intro = stage.late
    ? `Hello ${e.customerName}, a payment for ${e.title} was due on ${stage.dueOn} and we have not recorded it yet. If you have already paid, please send us the proof of payment.`
    : `Hello ${e.customerName}, the next payment for ${e.title} is due on ${stage.dueOn}.`;
  await sendBrandedEmail({
    to: e.email, subject: `${stage.late ? "Payment overdue" : "Payment due"}: ${e.title}`, replyTo: hotel.replyTo, text: `${intro}\n\n${stage.label}: ${nairaEvent(stage.left)}\n\nPay ${hotel.name} directly, the way you agreed with them. Reply to this email with any question.`,
    layout: {
      preheader: `${nairaEvent(stage.left)} due on ${stage.dueOn}.`, title: stage.late ? "A payment is overdue" : "A payment is due soon", intro,
      body: detailsPanel([{ label: "Booking", value: `${e.code}, ${e.title}` }, { label: stage.label, value: nairaEvent(stage.left) }]),
      footerNote: `Pay ${hotel.name} directly, the way you agreed with them. Reply to this email with any question.`,
    },
  });
  return true;
}

// ---------------------------------------------------------------- feedback

export const feedbackLink = (ctx: Pick<EventCtx, "tenantId">, eventId: string, origin: string) => `${origin}/event-feedback/${signEventLink("feedback", ctx.tenantId, eventId)}`;

/** Asks each customer once, the day after their event. */
export async function askForFeedback(ctx: EventCtx, origin: string): Promise<number> {
  const now = Date.now();
  const events = await loadEvents(ctx.db, ctx.tenantId, { stages: ["finished", "closed"], from: new Date(now - 5 * 86_400_000).toISOString() });
  let sent = 0;
  const hotel = events.length ? await hotelOf(ctx.db, ctx.tenantId) : null;
  for (const e of events) {
    if (!e.email || e.feedback || !e.endsAt || now - Date.parse(e.endsAt) < 12 * 3_600_000) continue;
    const { count, error } = await hotelDb(ctx.db).from("event_log").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenantId).eq("event_id", e.id).eq("action", "feedback_asked");
    check(error);
    if (count) continue;
    // Noted first: a customer who misses one email is better than one who gets it every day.
    await logEvent(ctx, e, { action: "feedback_asked", detail: `Asked ${e.email} how the event went.` });
    const link = feedbackLink(ctx, e.id, origin);
    const intro = `Hello ${e.customerName}, thank you for holding ${e.title} at ${hotel!.name}. How did it go? It takes one minute to tell us.`;
    await sendBrandedEmail({
      to: e.email, subject: `How was ${e.title}?`, replyTo: hotel!.replyTo, text: `${intro}\n\n${link}`,
      layout: { preheader: "It takes one minute.", title: "How did it go?", intro, buttons: [{ label: "Tell us", href: link }], footerNote: `You are getting this once because you held an event at ${hotel!.name}.` },
    });
    sent += 1;
  }
  return sent;
}

export async function feedbackPage(db: SupabaseClient, token: string): Promise<{ hotel: string; logoUrl: string | null; title: string; done: boolean }> {
  const { ctx, e } = await openFeedback(db, token);
  const hotel = await hotelOf(db, ctx.tenantId);
  return { hotel: hotel.name, logoUrl: hotel.logoUrl, title: e.title, done: Boolean(e.feedback) };
}
async function openFeedback(db: SupabaseClient, token: string) {
  const link = verifyEventLink("feedback", token);
  if (!link) throw new EventError("This link has run out.", 404);
  const ctx = await systemCtx(db, link.tenantId);
  return { ctx, e: await getEvent(ctx, link.id) };
}
export async function saveFeedback(db: SupabaseClient, token: string, p: { rating: number; comment: string }): Promise<void> {
  const { ctx, e } = await openFeedback(db, token);
  if (e.feedback) throw new EventError("You have already told us. Thank you.", 409);
  await patchEvent(ctx, e.id, { feedback: { rating: p.rating, comment: p.comment.trim(), at: new Date().toISOString() } });
  await sendAlert({ tenantId: ctx.tenantId, type: "event_feedback", title: `${e.code}: ${p.rating} out of 5`, body: `${e.customerName} on ${e.title}: ${p.comment.trim() || "no comment left"}`, severity: p.rating <= 2 ? "warning" : "info", entityType: "event", entityId: e.id });
}

// ---------------------------------------------------------------- website

export type PublicHall = { id: string; name: string; description: string; photos: string[]; layouts: { layout: Layout; capacity: number }[]; from: { price: number; per: "hour" | "half day" | "full day" } | null };
/** The halls for the hotel's website, or null while the hotel has the page switched off. */
export async function publicHalls(db: SupabaseClient, tenantId: string): Promise<PublicHall[] | null> {
  const ctx = await systemCtx(db, tenantId);
  if (!ctx.settings.websiteEnquiries) return null;
  return (await loadHalls(db, tenantId)).filter((h) => h.status === "active").map((h) => {
    const cheapest = (key: "hourly" | "halfDay" | "fullDay") => Math.min(...Object.values(h.prices).map((p) => p?.[key]).filter((n): n is number => typeof n === "number" && n > 0));
    // The smallest way to book it, named, so nobody reads an hourly price as the price of a day.
    const from = ([["hourly", "hour"], ["halfDay", "half day"], ["fullDay", "full day"]] as const).map(([key, per]) => ({ price: cheapest(key), per })).find((x) => Number.isFinite(x.price)) ?? null;
    return { id: h.id, name: h.name, description: h.description ?? "", photos: h.photos, layouts: h.layouts, from };
  });
}

/** Whether a hall is free on a day. It says only yes or no, never who has it. */
export async function hallFreeOn(db: SupabaseClient, tenantId: string, hallId: string, date: string): Promise<boolean> {
  const ctx = await systemCtx(db, tenantId);
  const hall = (await loadHalls(db, tenantId)).find((h) => h.id === hallId && h.status === "active");
  if (!hall || !ctx.settings.websiteEnquiries) throw new EventError("That hall was not found.", 404);
  const { data, error } = await hotelDb(db).from("event_space_blocks").select("id").eq("tenant_id", tenantId).in("space_id", occupiedHalls(hall)).overlaps("during", `[${localToIso(date, "00:00", ctx.timeZone)},${localToIso(addDays(date, 1), "00:00", ctx.timeZone)})`).or(`hold_expires_at.is.null,hold_expires_at.gt.${new Date().toISOString()}`).limit(1);
  check(error);
  return !data?.length;
}

export type EnquiryInput = { name: string; phone: string; email: string; company: string; eventType: string; guests: number; hallId: string | null; date: string; startTime: string; endTime: string; message: string };
/** Saves a website enquiry. It never holds a date: a person at the hotel decides that. */
export async function saveEnquiry(db: SupabaseClient, tenantId: string, p: EnquiryInput): Promise<string> {
  const ctx = await systemCtx(db, tenantId);
  if (!ctx.settings.websiteEnquiries) throw new EventError("This hotel isn't taking event enquiries online. Please call them.", 404);
  if (p.date < todayFor(ctx)) throw new EventError("Choose a date that hasn't passed.");
  const hall = p.hallId ? (await loadHalls(db, tenantId)).find((h) => h.id === p.hallId && h.status === "active") : null;
  const asked = `Asked on the website for ${p.date}, ${p.startTime} to ${p.endTime}${hall ? `, ${hall.name}` : ""}.`;
  const details = { title: `${p.name.trim()}: ${p.eventType}`, eventType: p.eventType, customerId: null, customerName: p.name, company: p.company, phone: p.phone, email: p.email, notes: [asked, p.message.trim()].filter(Boolean).join("\n"), guests: p.guests, packageId: null, dates: "none" as const, source: "website" as const };
  let id: string;
  try {
    const endDay = p.endTime <= p.startTime ? addDays(p.date, 1) : p.date;
    const layout = hall?.layouts.find((l) => l.capacity >= p.guests)?.layout ?? hall?.layouts[0]?.layout;
    id = await createEvent(ctx, { ...details, sessions: hall && layout ? [{ spaceId: hall.id, title: "", startsAt: localToIso(p.date, p.startTime, ctx.timeZone), endsAt: localToIso(endDay, p.endTime, ctx.timeZone), layout, priceKind: "auto" }] : [] });
  } catch (err) {
    // Too many guests for the hall, or no price set: the enquiry still matters, so keep it without the hall.
    if (!(err instanceof EventError)) throw err;
    id = await createEvent(ctx, { ...details, sessions: [] });
  }
  const e = await getEvent(ctx, id);
  await sendAlert({ tenantId, type: "event_enquiry", title: `${e.code} new enquiry from the website`, body: `${p.name.trim()}, ${p.phone}: ${p.guests} guests. ${asked}`, entityType: "event", entityId: id });
  return e.code;
}
