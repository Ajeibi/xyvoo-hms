import { getHmsAccessContext, hasSectionAccess } from "@/lib/hms/access";
import { listArCustomers } from "@/lib/hms/ar-customers";
import { todayFor, type EventCtx } from "@/lib/hms/events/bookings";
import { eventCtx } from "@/lib/hms/events/api";
import type { HmsSectionKey } from "@/lib/hms/department-access";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";

export type EventsPage = NonNullable<Awaited<ReturnType<typeof loadEventsPage>>>;

/** Who is looking at an events page, or null when their role has none of the sections. */
export async function loadEventsPage(slug: string, sections: HmsSectionKey[]) {
  const [access, auth] = await Promise.all([getHmsAccessContext(slug), requireHotelApiSection(slug, sections, "Your role can't open this.")]);
  if ("error" in auth) return null;
  const ctx = await eventCtx(auth);
  return { ctx, auth, access, can: (s: HmsSectionKey) => hasSectionAccess(access, s), today: todayFor(ctx) };
}

/** Customer accounts to choose from: the few details a booking needs. */
export async function customerPicks(ctx: Pick<EventCtx, "db" | "tenantId">): Promise<{ id: string; name: string; phone: string; email: string }[]> {
  return (await listArCustomers(ctx.db, ctx.tenantId, { status: ["active"] })).map((c) => ({ id: c.id, name: c.name, phone: c.phone ?? "", email: c.email ?? "" }));
}
