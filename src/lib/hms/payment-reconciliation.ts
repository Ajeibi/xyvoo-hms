import type { SupabaseClient } from "@supabase/supabase-js";
import { addDaysToDate, getHotelTimeZone, hotelLocalDate } from "@/lib/hms/business-date";
import { lookupActorSnapshot } from "@/lib/hms/audit";
import { decidePaymentConfirmation } from "@/lib/hms/payment-confirmation";
import type { ConfirmMethod } from "@/lib/hms/payment-confirmation-shared";
import {
  TRANSFER_DAY_WINDOW,
  matchPayments,
  reconSummary,
  type CashupFact,
  type PosSettlementFact,
  type PosTaking,
  type ReconItem,
  type ReconResult,
  type StatementLineFact,
} from "@/lib/hms/payment-reconciliation-shared";

/*
 * CP-13 server side: loads the payments waiting on "confirm later" (and the ones that went ahead on a fallback),
 * the facts to match them against, and runs the shared matcher. Bulk confirm re-runs the match on the server and
 * confirms only what still matches, through the same decidePaymentConfirmation accounting uses one at a time.
 *
 * Card machine takings are what the confirmation log holds for that machine and day (waiting or confirmed, never
 * rejected): the settlement is checked against the payments being reconciled. A place set to "no confirmation"
 * for card payments is not in the log, which the screen says.
 */

const n = (v: unknown) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export type ReconRow = ReconItem & {
  place: string;
  guestName: string | null;
  roomCode: string | null;
  askedByName: string | null;
  posTerminalName: string | null;
  state: string;
  result: ReconResult;
};

export type PosSettlementRow = { id: string; date: string; posTerminalId: string | null; posTerminalName: string; total: number; recorded: number; notes: string | null };

export type ReconciliationView = {
  ready: boolean;
  from: string;
  to: string;
  rows: ReconRow[];
  summary: ReturnType<typeof reconSummary>;
  settlements: PosSettlementRow[];
  terminals: { id: string; name: string }[];
  /** Days with card payments waiting and no settlement entered: the screen offers them first. */
  missingSettlements: { date: string; posTerminalId: string | null; posTerminalName: string; recorded: number }[];
  bankLinesLoaded: number;
};

type LogRow = {
  id: string;
  source: string;
  source_id: string | null;
  place: string;
  method: ConfirmMethod;
  amount: number;
  reference: string | null;
  state: string;
  mode: string;
  guest_name: string | null;
  room_code: string | null;
  asked_by: string | null;
  asked_at: string;
  match_ref?: string | null;
};

const LOG_COLUMNS = "id,source,source_id,place,method,amount,reference,state,mode,guest_name,room_code,asked_by,asked_at";

/** Which card machine each deposit / folio payment was taken on. Outlet tills don't name one. */
async function terminalsFor(db: SupabaseClient, tenantId: string, rows: LogRow[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const pos = rows.filter((r) => r.method === "pos" && r.source_id);
  const deposits = pos.filter((r) => r.source === "deposit").map((r) => r.source_id as string);
  const lines = pos.filter((r) => r.source === "folio_payment").map((r) => r.source_id as string);
  const [d, l] = await Promise.all([
    deposits.length
      ? db.schema("hotel").from("reservation_deposits").select("id,pos_terminal_id").eq("tenant_id", tenantId).in("id", deposits)
      : Promise.resolve({ data: [] as { id: string; pos_terminal_id: string | null }[] }),
    lines.length
      ? db.schema("hotel").from("folio_transactions").select("id,pos_terminal_id").eq("tenant_id", tenantId).in("id", lines)
      : Promise.resolve({ data: [] as { id: string; pos_terminal_id: string | null }[] }),
  ]);
  const bySource = new Map<string, string | null>();
  for (const x of [...((d.data ?? []) as { id: string; pos_terminal_id: string | null }[]), ...((l.data ?? []) as { id: string; pos_terminal_id: string | null }[])]) {
    bySource.set(x.id, x.pos_terminal_id ?? null);
  }
  for (const r of pos) out.set(r.id, bySource.get(r.source_id as string) ?? null);
  return out;
}

export async function loadReconciliation(
  db: SupabaseClient,
  tenantId: string,
  range: { from?: string | null; to?: string | null } = {},
): Promise<ReconciliationView> {
  const timeZone = await getHotelTimeZone(db, tenantId);
  const today = hotelLocalDate(new Date(), timeZone);
  const to = range.to && /^\d{4}-\d{2}-\d{2}$/.test(range.to) ? range.to : today;
  const from = range.from && /^\d{4}-\d{2}-\d{2}$/.test(range.from) ? range.from : addDaysToDate(to, -30);
  const empty: ReconciliationView = {
    ready: false,
    from,
    to,
    rows: [],
    summary: reconSummary([], []),
    settlements: [],
    terminals: [],
    missingSettlements: [],
    bankLinesLoaded: 0,
  };

  // A day wider on both sides, then filtered by hotel-local date.
  const fromIso = new Date(Date.parse(`${addDaysToDate(from, -1)}T00:00:00Z`)).toISOString();
  const toIso = new Date(Date.parse(`${addDaysToDate(to, 2)}T00:00:00Z`)).toISOString();
  const [open, posLog, settlementsRes, terminalsRes] = await Promise.all([
    db
      .schema("hotel")
      .from("payment_confirmations")
      .select(LOG_COLUMNS)
      .eq("tenant_id", tenantId)
      .in("state", ["awaiting", "pending_fallback"])
      .gte("asked_at", fromIso)
      .lt("asked_at", toIso)
      .order("asked_at", { ascending: true })
      .limit(1000),
    db
      .schema("hotel")
      .from("payment_confirmations")
      .select(LOG_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("method", "pos")
      .neq("state", "rejected")
      .gte("asked_at", fromIso)
      .lt("asked_at", toIso)
      .limit(5000),
    db.schema("hotel").from("pos_settlements").select("id,pos_terminal_id,business_date,total,notes").eq("tenant_id", tenantId).gte("business_date", from).lte("business_date", to),
    db.schema("hotel").from("pos_terminals").select("id,name,is_active").eq("tenant_id", tenantId).order("name"),
  ]);
  if (open.error || settlementsRes.error) return empty;

  const localDate = (iso: string) => hotelLocalDate(new Date(iso), timeZone);
  const inRange = (r: LogRow) => {
    const d = localDate(r.asked_at);
    return d >= from && d <= to;
  };
  // "before" payments still waiting are the desk's live queue (the inbox), not reconciliation's.
  const waiting = ((open.data ?? []) as LogRow[]).filter((r) => inRange(r) && (r.mode === "later" || r.state === "pending_fallback"));
  const posRows = ((posLog.data ?? []) as LogRow[]).filter(inRange);
  const terminalOf = await terminalsFor(db, tenantId, [...waiting, ...posRows]);
  const terminalName = new Map(((terminalsRes.data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const nameOfTerminal = (id: string | null) => (id ? (terminalName.get(id) ?? "Removed machine") : "No machine named");

  const items: ReconItem[] = waiting.map((r) => ({
    id: r.id,
    method: r.method,
    amount: n(r.amount),
    reference: r.reference,
    date: localDate(r.asked_at),
    askedBy: r.asked_by,
    posTerminalId: terminalOf.get(r.id) ?? null,
  }));
  const posTakings: PosTaking[] = posRows.map((r) => ({ date: localDate(r.asked_at), posTerminalId: terminalOf.get(r.id) ?? null, amount: n(r.amount) }));

  // Cash-ups for those days (a returned one doesn't count: the cashier is redoing it).
  const cashDays = items.filter((i) => i.method === "cash");
  let cashups: CashupFact[] = [];
  if (cashDays.length) {
    const { data } = await db
      .schema("hotel")
      .from("cashier_cashups")
      .select("id,business_date,cashier_id,variance,status")
      .eq("tenant_id", tenantId)
      .gte("business_date", from)
      .lte("business_date", to);
    cashups = ((data ?? []) as Record<string, unknown>[]).map((c) => ({
      id: c.id as string,
      date: c.business_date as string,
      personId: c.cashier_id as string,
      variance: n(c.variance),
      status: c.status as string,
    }));
  }

  // Bank statement lines near the transfers, minus lines already used by a confirmed payment.
  let statementLines: StatementLineFact[] = [];
  const usedLineIds: string[] = [];
  if (items.some((i) => i.method === "transfer")) {
    const [{ data: lines }, { data: used }] = await Promise.all([
      db
        .schema("hotel")
        .from("bank_reconciliation_lines")
        .select("id,line_date,amount,reference,description")
        .eq("tenant_id", tenantId)
        .gte("line_date", addDaysToDate(from, -1))
        .lte("line_date", addDaysToDate(to, TRANSFER_DAY_WINDOW))
        .gt("amount", 0)
        .limit(5000),
      db.schema("hotel").from("payment_confirmations").select("match_ref").eq("tenant_id", tenantId).like("match_ref", "bank_line:%"),
    ]);
    statementLines = ((lines ?? []) as Record<string, unknown>[]).map((l) => ({
      id: l.id as string,
      date: l.line_date as string,
      amount: n(l.amount),
      reference: (l.reference as string | null) ?? null,
      description: (l.description as string | null) ?? "",
    }));
    for (const u of (used ?? []) as { match_ref: string | null }[]) if (u.match_ref) usedLineIds.push(u.match_ref.slice("bank_line:".length));
  }

  const settlements: PosSettlementFact[] = ((settlementsRes.data ?? []) as Record<string, unknown>[]).map((s) => ({
    id: s.id as string,
    date: s.business_date as string,
    posTerminalId: (s.pos_terminal_id as string | null) ?? null,
    total: n(s.total),
  }));

  const results = matchPayments({ items, cashups, settlements, posTakings, statementLines, usedLineIds });
  const resultOf = new Map(results.map((r) => [r.id, r]));

  const people = Array.from(new Set(waiting.map((r) => r.asked_by).filter((x): x is string => Boolean(x))));
  const names = new Map<string, string>();
  await Promise.all(
    people.map(async (id) => {
      const s = await lookupActorSnapshot(db, tenantId, id).catch(() => null);
      if (s?.name) names.set(id, s.name);
    }),
  );

  const recordedFor = (date: string, terminal: string | null) =>
    Math.round(posTakings.filter((t) => t.date === date && t.posTerminalId === terminal).reduce((s, t) => s + t.amount, 0) * 100) / 100;

  const missing = new Map<string, { date: string; posTerminalId: string | null; posTerminalName: string; recorded: number }>();
  for (const i of items) {
    if (i.method !== "pos") continue;
    if (settlements.some((s) => s.date === i.date && s.posTerminalId === i.posTerminalId)) continue;
    const key = `${i.date}|${i.posTerminalId ?? ""}`;
    if (!missing.has(key)) missing.set(key, { date: i.date, posTerminalId: i.posTerminalId, posTerminalName: nameOfTerminal(i.posTerminalId), recorded: recordedFor(i.date, i.posTerminalId) });
  }

  return {
    ready: true,
    from,
    to,
    rows: waiting.map((r, idx) => ({
      ...items[idx],
      place: r.place,
      guestName: r.guest_name,
      roomCode: r.room_code,
      askedByName: r.asked_by ? (names.get(r.asked_by) ?? "Staff") : null,
      posTerminalName: r.method === "pos" ? nameOfTerminal(items[idx].posTerminalId) : null,
      state: r.state,
      result: resultOf.get(r.id)!,
    })),
    summary: reconSummary(results, items),
    settlements: ((settlementsRes.data ?? []) as Record<string, unknown>[])
      .map((s) => ({
        id: s.id as string,
        date: s.business_date as string,
        posTerminalId: (s.pos_terminal_id as string | null) ?? null,
        posTerminalName: nameOfTerminal((s.pos_terminal_id as string | null) ?? null),
        total: n(s.total),
        recorded: recordedFor(s.business_date as string, (s.pos_terminal_id as string | null) ?? null),
        notes: (s.notes as string | null) ?? null,
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.posTerminalName.localeCompare(b.posTerminalName)),
    terminals: ((terminalsRes.data ?? []) as { id: string; name: string; is_active: boolean }[]).filter((t) => t.is_active).map((t) => ({ id: t.id, name: t.name })),
    missingSettlements: [...missing.values()].sort((a, b) => a.date.localeCompare(b.date)),
    bankLinesLoaded: statementLines.length,
  };
}

/** Enters (or corrects) a machine's settlement for a day. */
export async function savePosSettlement(
  db: SupabaseClient,
  args: { tenantId: string; userId: string; posTerminalId: string | null; businessDate: string; total: number; notes?: string | null },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (args.posTerminalId) {
    const { data: t } = await db.schema("hotel").from("pos_terminals").select("id").eq("tenant_id", args.tenantId).eq("id", args.posTerminalId).maybeSingle();
    if (!t) return { ok: false, status: 404, error: "That card machine isn't on this hotel's list." };
  }
  let q = db.schema("hotel").from("pos_settlements").select("id").eq("tenant_id", args.tenantId).eq("business_date", args.businessDate);
  q = args.posTerminalId ? q.eq("pos_terminal_id", args.posTerminalId) : q.is("pos_terminal_id", null);
  const { data: existing, error: findErr } = await q.maybeSingle();
  if (findErr) return { ok: false, status: 503, error: "Card machine settlements aren't set up yet: the database update for them hasn't been run." };
  const values = { total: Math.round(args.total * 100) / 100, notes: args.notes?.trim() || null, entered_by: args.userId, updated_at: new Date().toISOString() };
  const { error } = existing
    ? await db.schema("hotel").from("pos_settlements").update(values).eq("id", existing.id as string)
    : await db.schema("hotel").from("pos_settlements").insert({ tenant_id: args.tenantId, pos_terminal_id: args.posTerminalId, business_date: args.businessDate, ...values });
  if (error) return { ok: false, status: 500, error: "Could not save the settlement." };
  return { ok: true };
}

/**
 * Confirms the picked payments that still match. The match is worked out again here, so a stale screen can't
 * confirm something that no longer matches; what doesn't is skipped and reported.
 */
export async function confirmMatched(
  db: SupabaseClient,
  args: { tenantId: string; userId: string; ids: string[]; from?: string | null; to?: string | null },
): Promise<{ confirmed: number; skipped: { id: string; reason: string }[] }> {
  const view = await loadReconciliation(db, args.tenantId, { from: args.from, to: args.to });
  const byId = new Map(view.rows.map((r) => [r.id, r]));
  const skipped: { id: string; reason: string }[] = [];
  let confirmed = 0;
  for (const id of args.ids) {
    const row = byId.get(id);
    if (!row) {
      skipped.push({ id, reason: "Not waiting any more, or outside the dates shown." });
      continue;
    }
    if (row.result.status !== "matched") {
      skipped.push({ id, reason: row.result.note });
      continue;
    }
    const out = await decidePaymentConfirmation(db, { tenantId: args.tenantId, userId: args.userId, id, action: "confirm" });
    if (!out.ok) {
      skipped.push({ id, reason: out.error });
      continue;
    }
    if (row.result.matchRef) await db.schema("hotel").from("payment_confirmations").update({ match_ref: row.result.matchRef }).eq("tenant_id", args.tenantId).eq("id", id);
    confirmed += 1;
  }
  return { confirmed, skipped };
}
