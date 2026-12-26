import { createEvent, findClashes, suggestHalls } from "@/lib/hms/events/bookings";
import { bodyOf, eventRoute } from "@/lib/hms/events/api";
import { NewEventSchema, SessionSchema, SessionsSchema } from "@/lib/hms/events/schemas";
import { loadHalls, pricingRules } from "@/lib/hms/events/spaces";
import { hallPrice } from "@/lib/hms/events/shared";
import { z } from "zod";

/** POST /api/hotel/events - a new booking, or a look at whether halls are free (saves nothing). */
const Check = z.object({ sessions: SessionsSchema, exceptEventId: z.string().uuid().optional(), guests: z.number().int().min(0).default(0) });

export async function POST(req: Request) {
  const body = await bodyOf(req);
  return eventRoute(body.slug, ["events"], async (ctx) => {
    if (body.action === "check") {
      const p = Check.parse(body);
      const halls = await loadHalls(ctx.db, ctx.tenantId);
      const sessions = p.sessions.map((s) => {
        const hall = halls.find((h) => h.id === s.spaceId);
        return { ...s, setupMinutes: s.setupMinutes ?? hall?.setupMinutes ?? 0, cleanupMinutes: s.cleanupMinutes ?? hall?.cleanupMinutes ?? 0 };
      });
      const prices = p.sessions.map((s) => {
        const hall = halls.find((h) => h.id === s.spaceId);
        return hall ? hallPrice(hall, s, pricingRules(ctx.settings), ctx.timeZone) : { ok: false as const, error: "Choose a hall." };
      });
      const clashes = await findClashes(ctx, halls, sessions, p.exceptEventId);
      const first = p.sessions[0];
      const suggestions = first && clashes.length ? await suggestHalls(ctx, { startsAt: first.startsAt, endsAt: first.endsAt, guests: p.guests, layout: SessionSchema.shape.layout.parse(first.layout), exceptEventId: p.exceptEventId, halls }) : [];
      return { clashes, prices, suggestions };
    }
    return { id: await createEvent(ctx, NewEventSchema.parse(body)) };
  });
}
