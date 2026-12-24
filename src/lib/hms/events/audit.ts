import type { SupabaseClient } from "@supabase/supabase-js";
import { eventMoney, loadEvents, type EventRecord } from "@/lib/hms/events/load";
import { EventError } from "@/lib/hms/events/spaces";
import { addDays, localParts, nairaEvent } from "@/lib/hms/events/shared";

/** What the night audit should mention: events that are over but not closed, and coming events that are late with a payment. */
export function auditLines(events: EventRecord[], auditDate: string, timeZone: string): string[] {
  const soon = addDays(auditDate, 7);
  const out: string[] = [];
  for (const e of events) {
    if (!e.startsAt || !e.endsAt) continue;
    const name = `${e.code} · ${e.title}`;
    const first = localParts(e.startsAt, timeZone).date;
    const last = localParts(e.endsAt, timeZone).date;
    if (e.stage === "finished") out.push(`${name} · finished, not closed`);
    else if (last <= auditDate) out.push(`${name} · ${e.stage === "confirmed" ? "never started" : "not marked finished"}`);
    else if (e.stage === "confirmed" && first <= soon) {
      const late = eventMoney(e, auditDate).stages.filter((s) => s.state === "late").reduce((sum, s) => sum + s.left, 0);
      if (late > 0) out.push(`${name} · on ${first} · late with ${nairaEvent(late)}`);
    }
  }
  return out;
}

/** Null when the hotel's database has no events tables yet. */
export async function eventsForAudit(db: SupabaseClient, tenantId: string, auditDate: string, timeZone: string): Promise<string[] | null> {
  try {
    return auditLines(await loadEvents(db, tenantId, { stages: ["confirmed", "in_progress", "finished"] }), auditDate, timeZone);
  } catch (error) {
    if (error instanceof EventError && error.status === 503) return null;
    return ["Events couldn't be read. Open Halls & Events and check them yourself."];
  }
}
