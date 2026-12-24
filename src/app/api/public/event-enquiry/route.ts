import { NextResponse } from "next/server";
import { z } from "zod";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { bodyOf, eventProblem, zDay, zId, zName, zText } from "@/lib/hms/events/api";
import { hallFreeOn, saveEnquiry } from "@/lib/hms/events/customer";
import { EVENT_TYPES } from "@/lib/hms/events/shared";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { hotelSlugForRequest } from "@/lib/hms/site/booking";
import { getHotelSite } from "@/lib/hms/site/site";
import { clientIp, rateLimitShared } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** POST /api/public/event-enquiry - "is this hall free?" and the enquiry form on the hotel's own website. */
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time.");
const Free = z.object({ hallId: zId, date: zDay });
const Enquiry = z.object({
  name: zName("your name"), phone: zName("your phone number", 40), email: z.union([z.literal(""), z.string().trim().email("Check your email address.").max(200)]).default(""), company: zText(120),
  eventType: z.enum(EVENT_TYPES), guests: z.number({ message: "Enter how many guests." }).int().min(1, "Enter how many guests.").max(100_000), hallId: zId.nullable().default(null),
  date: zDay, startTime: time, endTime: time, message: zText(2000),
});

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const checking = body.action === "free";
  const limit = await rateLimitShared(`event-${checking ? "free" : "enquiry"}:${clientIp(req)}`, checking ? 60 : 5, 10 * 60 * 1000);
  if (!limit.ok) return NextResponse.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  // A box people can't see; only robots fill it.
  if (typeof body.website === "string" && body.website) return NextResponse.json({ ok: true });

  try {
    const slug = await hotelSlugForRequest(req);
    const tenant = slug ? await getHotelTenantBySlug(slug) : null;
    const site = tenant ? await getHotelSite(tenant.id) : null;
    if (!slug || !tenant || !site) return NextResponse.json({ error: "This hotel was not found." }, { status: 404 });
    if (!site.published && "error" in (await requireHotelApiMember(slug))) return NextResponse.json({ error: "This hotel was not found." }, { status: 404 });
    const db = createServerSupabaseClient();
    if (checking) {
      const p = Free.parse(body);
      return NextResponse.json({ ok: true, free: await hallFreeOn(db, tenant.id, p.hallId, p.date) }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ ok: true, code: await saveEnquiry(db, tenant.id, Enquiry.parse(body)) });
  } catch (e) {
    return eventProblem(e);
  }
}
