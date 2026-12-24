import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Whose card and transfer money a shift counts. A person's own shift counts what they took. The desk's shared
 * drawer also counts what everyone else took at the desk while they had no shift of their own, because that is
 * the shift findMoneyShift gives those payments to. Cash is already tied to its drawer, so it needs none of this.
 */

export type TakingsSession = { id?: string; tenant_id: string; opened_at: string; opened_by?: string | null; desk_drawer?: boolean | null };

/** One thing taken or given back: who recorded it, when, and the shift it was stamped with, if any. */
export type Taking = { by: unknown; at: unknown; shiftId?: unknown };

/** True when the shift counts other people's takings too (the shared desk drawer). */
export function countsWholeDesk(session: TakingsSession): boolean {
  return Boolean(session.desk_drawer && session.id && session.opened_by);
}

type Own = { opened_by: string | null; opened_at: string; closed_at: string | null };

/** Whether a taking belongs to the shared drawer. Pure, for tests. */
export function belongsToDesk(session: TakingsSession, othersShifts: Own[], t: Taking): boolean {
  if (t.shiftId) return t.shiftId === session.id;
  // Nobody's name on it: paid online or posted by the system, so it never went through the desk.
  if (!t.by) return false;
  if (t.by === session.opened_by) return true;
  const at = Date.parse(String(t.at));
  return !othersShifts.some((s) => s.opened_by === t.by && Date.parse(s.opened_at) <= at && (!s.closed_at || at < Date.parse(s.closed_at)));
}

/**
 * The test for one shared drawer up to `until`, with everyone's own shifts in that time already read.
 * Only for a session where `countsWholeDesk` is true; other shifts filter by their person in the query.
 */
export async function deskTakings(service: SupabaseClient, session: TakingsSession, until: string): Promise<(t: Taking) => boolean> {
  const shifts = () =>
    service.schema("hotel").from("cash_float_sessions").select("opened_by,opened_at,closed_at").eq("tenant_id", session.tenant_id).neq("opened_by", session.opened_by as string).lt("opened_at", until);
  const [open, closed] = await Promise.all([shifts().is("closed_at", null), shifts().gt("closed_at", session.opened_at)]);
  if (open.error || closed.error) throw new Error(`The desk's shifts could not be read: ${(open.error ?? closed.error)!.message}`);
  const others = [...(open.data ?? []), ...(closed.data ?? [])] as Own[];
  return (t) => belongsToDesk(session, others, t);
}
