import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupActorSnapshot } from "@/lib/hms/audit";
import type { ShiftRow } from "@/lib/hms/cashier/shifts";
import { countsWholeDesk, deskTakings } from "@/lib/hms/shifts/desk-takings";

/*
 * Every payment and refund inside one money shift, with the name of the person who recorded it. The cash-up
 * sheet lists these. They are the same ones the shift's totals count: cash by its drawer, card machine and
 * bank transfers by who took them and when.
 */

export type ShiftLine = {
  id: string;
  at: string;
  what: string;
  method: "cash" | "pos" | "transfer";
  /** Money given back is negative. */
  amount: number;
  by: string | null;
  byName: string;
};

export type PersonTakings = { by: string | null; name: string; cash: number; pos: number; transfer: number; total: number };

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** What each person took, less what they gave back, biggest first. Pure, for tests. */
export function takingsByPerson(lines: ShiftLine[]): PersonTakings[] {
  const people = new Map<string, PersonTakings>();
  for (const l of lines) {
    const key = l.by ?? "";
    const p = people.get(key) ?? { by: l.by, name: l.byName, cash: 0, pos: 0, transfer: 0, total: 0 };
    p[l.method] = round2(p[l.method] + l.amount);
    p.total = round2(p.total + l.amount);
    people.set(key, p);
  }
  return [...people.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

type Raw = Omit<ShiftLine, "byName"> & { knownName?: string | null };

export async function listShiftLines(service: SupabaseClient, shift: ShiftRow): Promise<ShiftLine[]> {
  const until = shift.closed_at ?? new Date(Date.now() + 60_000).toISOString();
  // The desk's shared drawer lists what everyone took into it, by the same rule its totals use.
  const wholeDesk = countsWholeDesk(shift);
  const db = service.schema("hotel");
  const folio = () => db.from("folio_transactions").select("id,created_at,kind,method,amount,description,posted_by,metadata").eq("tenant_id", shift.tenant_id).in("kind", ["payment", "refund"]).is("voided_at", null);
  const deposits = () => db.from("reservation_deposits").select("id,received_at,settled_at,amount,created_by,settled_by").eq("tenant_id", shift.tenant_id);
  const hall = () => db.from("event_payments").select("id,recorded_at,direction,method,amount,kind,recorded_by,recorded_by_name").eq("tenant_id", shift.tenant_id).eq("status", "recorded").in("direction", ["in", "out"]);

  let nonCash = folio().in("method", ["pos", "card", "transfer"]).gte("created_at", shift.opened_at).lt("created_at", until);
  let cardIn = deposits().in("method", ["card", "pos"]).gte("received_at", shift.opened_at).lt("received_at", until);
  let cardOut = deposits().eq("status", "refunded").eq("settle_method", "pos").gte("settled_at", shift.opened_at).lt("settled_at", until);
  if (!wholeDesk) {
    nonCash = nonCash.eq("posted_by", shift.opened_by);
    cardIn = cardIn.eq("created_by", shift.opened_by);
    cardOut = cardOut.eq("settled_by", shift.opened_by);
  }
  const [cash, other, cashIn, cashOut, cIn, cOut, hallCash, hallOther, atDesk] = await Promise.all([
    folio().eq("cash_float_session_id", shift.id),
    nonCash,
    // Deposits taken in cash into this drawer, and those paid back out of it.
    deposits().eq("cash_float_session_id", shift.id),
    deposits().eq("settle_cash_float_session_id", shift.id).eq("status", "refunded"),
    cardIn,
    cardOut,
    hall().eq("cash_session_id", shift.id).eq("method", "cash"),
    hall().in("method", ["pos", "transfer"]).eq("recorded_by", shift.opened_by).gte("recorded_at", shift.opened_at).lt("recorded_at", until),
    wholeDesk ? deskTakings(service, shift, until) : null,
  ]);
  // Halls and events may not be set up in this hotel's database yet; anything else unread would leave gaps in the list.
  for (const r of [cash, other, cashIn, cashOut, cIn, cOut]) if (r.error) throw new Error(`The shift's payments could not be read: ${r.error.message}`);

  const abs = (v: unknown) => Math.abs(Number(v) || 0);
  const taken = (d: { id: unknown; received_at: unknown; amount: unknown; created_by: unknown }, method: Raw["method"]): Raw => ({ id: `in-${d.id}`, at: String(d.received_at), what: "Reservation deposit", method, amount: abs(d.amount), by: (d.created_by as string | null) ?? null });
  const givenBack = (d: { id: unknown; settled_at: unknown; amount: unknown; settled_by: unknown }, method: Raw["method"]): Raw => ({ id: `out-${d.id}`, at: String(d.settled_at), what: "Reservation deposit refunded", method, amount: -abs(d.amount), by: (d.settled_by as string | null) ?? null });
  const raw: Raw[] = [
    ...[...(cash.data ?? []), ...(other.data ?? []).filter((l) => !atDesk || atDesk({ by: l.posted_by, at: l.created_at, shiftId: (l.metadata as { shift_id?: string } | null)?.shift_id }))].map((l): Raw => ({
      id: l.id as string,
      at: l.created_at as string,
      what: (l.description as string | null) || (l.kind === "refund" ? "Refund" : "Payment"),
      method: l.method === "transfer" ? "transfer" : l.method === "cash" ? "cash" : "pos",
      amount: abs(l.amount) * (l.kind === "refund" ? -1 : 1),
      by: (l.posted_by as string | null) ?? null,
    })),
    ...(cashIn.data ?? []).map((d) => taken(d, "cash")),
    ...(cashOut.data ?? []).map((d) => givenBack(d, "cash")),
    ...(cIn.data ?? []).filter((d) => !atDesk || atDesk({ by: d.created_by, at: d.received_at })).map((d) => taken(d, "pos")),
    ...(cOut.data ?? []).filter((d) => !atDesk || atDesk({ by: d.settled_by, at: d.settled_at })).map((d) => givenBack(d, "pos")),
    ...[...(hallCash.data ?? []), ...(hallOther.data ?? [])].map((p): Raw => ({
      id: `hall-${p.id}`,
      at: p.recorded_at as string,
      what: `Hall booking${p.kind === "caution" ? " caution fee" : ""}${p.direction === "out" ? " refunded" : ""}`,
      method: p.method as Raw["method"],
      amount: abs(p.amount) * (p.direction === "out" ? -1 : 1),
      by: (p.recorded_by as string | null) ?? null,
      knownName: p.recorded_by_name as string | null,
    })),
  ];

  const names = new Map<string, string>();
  if (shift.opened_by_name) names.set(shift.opened_by, shift.opened_by_name);
  for (const l of raw) if (l.by && l.knownName && !names.has(l.by)) names.set(l.by, l.knownName);
  const unknown = [...new Set(raw.map((l) => l.by).filter((id): id is string => Boolean(id) && !names.has(id as string)))];
  await Promise.all(
    unknown.map(async (id) => {
      const snap = await lookupActorSnapshot(service, shift.tenant_id, id).catch(() => null);
      names.set(id, snap?.name ?? "Former staff");
    }),
  );

  const seen = new Set<string>();
  return raw
    .filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((l) => ({ id: l.id, at: l.at, what: l.what, method: l.method, amount: l.amount, by: l.by, byName: l.by ? names.get(l.by)! : "Recorded by the system" }));
}
