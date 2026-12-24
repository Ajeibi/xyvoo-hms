import type { EventCtx } from "@/lib/hms/events/bookings";
import { allRows, eventMoney, loadEvents, type EventCost, type EventRecord } from "@/lib/hms/events/load";
import { hotelDb, loadHalls } from "@/lib/hms/events/spaces";
import { issuedStockCost } from "@/lib/hms/events/work";
import { addDays, daysBetween, eventTypeLabel, isLiveStage, localParts, localToIso, roundMoney } from "@/lib/hms/events/shared";

/* The events reports. A cost nobody recorded is shown as missing; it is never treated as zero. */

export type EventProfit = {
  id: string; code: string; title: string; type: string; day: string; halls: string[]; guests: number;
  /** Income without VAT and the state levy. */
  income: number; billed: number; paid: number; owed: number;
  costs: { food: number; stock: number; staff: number; diesel: number; hired: number; repair: number; other: number };
  cost: number; profit: number; margin: number | null;
  missing: string[];
};
export type EventGroupRow = { label: string; events: number; income: number; profit: number; guests: number };
export type EventReport = {
  from: string; until: string;
  events: EventProfit[];
  totals: { events: number; guests: number; income: number; cost: number; profit: number; missing: number; owed: number; cancelFees: number };
  byHall: (EventGroupRow & { daysUsed: number; daysInPeriod: number })[];
  byDay: EventGroupRow[]; byType: EventGroupRow[];
  /** Bookings first made in the period, and what became of them. */
  pipeline: { made: number; quoted: number; won: number; lost: number; cancelled: number; open: number; wonPercent: number | null; lostReasons: { reason: string; count: number }[] };
  /** Money still to come, by month. Confirmed dates and dates only on hold are kept apart. */
  expected: { month: string; confirmed: number; held: number; events: number }[];
  /** Coming weekends with nothing booked, per hall. */
  emptyWeekends: { hall: string; days: string[]; free: number; outOf: number }[];
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** Income, costs and what is left for one event. */
export function profitOf(e: EventRecord, costs: Pick<EventCost, "kind" | "amount">[], stock: { cost: number; unpriced: number } | undefined, today: string, timeZone: string): EventProfit {
  const m = eventMoney(e, today);
  const income = roundMoney(m.totals.revenueHall + m.totals.revenueFood);
  const by = { food: 0, stock: 0, staff: 0, diesel: 0, hired: 0, repair: 0, other: 0 };
  for (const c of costs) by[c.kind as keyof typeof by] = roundMoney(by[c.kind as keyof typeof by] + c.amount);
  by.stock = roundMoney(by.stock + (stock?.cost ?? 0));
  const cost = roundMoney(Object.values(by).reduce((a, b) => a + b, 0));
  const missing: string[] = [];
  const has = (kind: string) => costs.some((c) => c.kind === kind);
  if (m.totals.food > 0 && !has("food") && !has("stock") && !stock) missing.push("Food");
  if (stock?.unpriced) missing.push("Some stock has no price");
  if (!has("staff")) missing.push("Staff");
  if (!has("diesel")) missing.push("Diesel");
  const profit = roundMoney(income - cost);
  return {
    id: e.id, code: e.code, title: e.title, type: eventTypeLabel(e.eventType), day: e.startsAt ? localParts(e.startsAt, timeZone).date : "", halls: [...new Set(e.sessions.map((s) => s.hallName))], guests: m.guests,
    income, billed: m.total, paid: m.paid, owed: m.owed, costs: by, cost, profit, margin: income > 0 ? Math.round((profit / income) * 1000) / 10 : null, missing,
  };
}

export async function costsFor(ctx: Pick<EventCtx, "db" | "tenantId">, ids: string[]): Promise<Map<string, { kind: EventCost["kind"]; amount: number }[]>> {
  const out = new Map<string, { kind: EventCost["kind"]; amount: number }[]>();
  for (let i = 0; i < ids.length; i += 50) {
    const rows = await allRows((from, to) => hotelDb(ctx.db).from("event_costs").select("id,event_id,kind,amount").eq("tenant_id", ctx.tenantId).in("event_id", ids.slice(i, i + 50)).order("id").range(from, to));
    for (const r of rows) out.set(r.event_id, [...(out.get(r.event_id) ?? []), { kind: r.kind, amount: Number(r.amount) }]);
  }
  return out;
}

function group(rows: { keys: string[]; p: EventProfit }[], order: string[]): EventGroupRow[] {
  const out = new Map<string, EventGroupRow>(order.map((label) => [label, { label, events: 0, income: 0, profit: 0, guests: 0 }]));
  for (const { keys, p } of rows) {
    for (const label of keys) {
      const g = out.get(label) ?? { label, events: 0, income: 0, profit: 0, guests: 0 };
      // An event in two halls gives each hall an equal part, so the rows add up to the total.
      out.set(label, { label, events: g.events + 1, guests: g.guests + p.guests, income: roundMoney(g.income + p.income / keys.length), profit: roundMoney(g.profit + p.profit / keys.length) });
    }
  }
  return [...out.values()].filter((g) => g.events);
}

export async function eventReport(ctx: EventCtx, from: string, until: string, today: string): Promise<EventReport> {
  const start = localToIso(from, "00:00", ctx.timeZone);
  const end = localToIso(addDays(until, 1), "00:00", ctx.timeZone);
  const [inPeriod, made, coming, halls] = await Promise.all([
    loadEvents(ctx.db, ctx.tenantId, { from: start, until: end }),
    loadEvents(ctx.db, ctx.tenantId, { createdFrom: start, createdUntil: end }),
    loadEvents(ctx.db, ctx.tenantId, { from: new Date().toISOString(), stages: ["enquiry", "quoted", "confirmed", "in_progress", "finished"] }),
    loadHalls(ctx.db, ctx.tenantId),
  ]);
  const day = (iso: string) => localParts(iso, ctx.timeZone).date;
  // An event belongs to the day it starts, so one that crosses the end of a month is counted once.
  const starting = inPeriod.filter((e) => e.startsAt && day(e.startsAt) >= from && day(e.startsAt) <= until);
  const held = starting.filter((e) => e.stage === "finished" || e.stage === "closed" || e.stage === "in_progress");
  const ids = held.map((e) => e.id);
  const [costs, stock] = await Promise.all([costsFor(ctx, ids), issuedStockCost(ctx, ids)]);
  const events = held.map((e) => profitOf(e, costs.get(e.id) ?? [], stock.get(e.id), today, ctx.timeZone)).sort((a, b) => b.day.localeCompare(a.day));
  const sum = (f: (p: EventProfit) => number) => roundMoney(events.reduce((s, p) => s + f(p), 0));

  // Joined halls take up their parts too, so a hall is "used" when it or anything it is joined with is booked.
  const usedBy = new Map<string, Set<string>>();
  const addUsed = (e: EventRecord) => {
    for (const s of e.sessions) {
      const hall = halls.find((x) => x.id === s.spaceId);
      const taken = halls.filter((x) => x.id === s.spaceId || hall?.partIds.includes(x.id) || x.partIds.includes(s.spaceId) || x.partIds.some((p) => hall?.partIds.includes(p)));
      // The last minute that is used, so an event that ends at midnight doesn't take the next day.
      const last = day(new Date(Date.parse(s.endsAt) - 60_000).toISOString());
      for (let d = day(s.startsAt); d <= last; d = addDays(d, 1)) for (const t of taken) usedBy.set(t.id, (usedBy.get(t.id) ?? new Set()).add(d));
    }
  };
  for (const e of [...inPeriod, ...coming]) if (isLiveStage(e.stage) || e.stage === "closed" || (e.holdExpiresAt && (e.stage === "enquiry" || e.stage === "quoted"))) addUsed(e);
  const daysInPeriod = daysBetween(from, until) + 1;
  const hallRows = new Map(group(events.map((p) => ({ keys: p.halls.length ? p.halls : ["No hall"], p })), halls.map((x) => x.name)).map((g) => [g.label, g]));

  const weekend: string[] = [];
  for (let i = 0; i < 56; i += 1) {
    const d = addDays(today, i);
    if (ctx.settings.weekendDays.includes(weekdayOf(d))) weekend.push(d);
  }

  const months = new Map<string, { month: string; confirmed: number; held: number; events: number }>();
  for (const e of coming) {
    const live = isLiveStage(e.stage);
    if (!live && !(e.holdExpiresAt && Date.parse(e.holdExpiresAt) > Date.now())) continue;
    const left = eventMoney(e, today).owed;
    if (!e.startsAt || left <= 0) continue;
    const month = day(e.startsAt).slice(0, 7);
    const row = months.get(month) ?? { month, confirmed: 0, held: 0, events: 0 };
    row[live ? "confirmed" : "held"] = roundMoney(row[live ? "confirmed" : "held"] + left);
    row.events += 1;
    months.set(month, row);
  }

  const won = made.filter((e) => e.confirmedAt).length;
  const lost = made.filter((e) => e.stage === "lost");
  const reasons = new Map<string, number>();
  for (const e of lost) reasons.set(e.lostReason ?? "Not given", (reasons.get(e.lostReason ?? "Not given") ?? 0) + 1);
  return {
    from, until, events,
    totals: { events: events.length, guests: sum((p) => p.guests), income: sum((p) => p.income), cost: sum((p) => p.cost), profit: sum((p) => p.profit), missing: events.filter((p) => p.missing.length).length, owed: sum((p) => p.owed), cancelFees: roundMoney(starting.filter((e) => e.stage === "cancelled").reduce((s, e) => s + (e.cancelFee ?? 0), 0)) },
    byHall: halls.map((x) => ({ ...(hallRows.get(x.name) ?? { label: x.name, events: 0, income: 0, profit: 0, guests: 0 }), daysUsed: [...(usedBy.get(x.id) ?? [])].filter((d) => d >= from && d <= until).length, daysInPeriod })).sort((a, b) => b.income - a.income),
    byDay: group(events.map((p) => ({ keys: [DAYS[weekdayOf(p.day)]!], p })), DAYS),
    byType: group(events.map((p) => ({ keys: [p.type], p })), []).sort((a, b) => b.income - a.income),
    pipeline: {
      made: made.length, quoted: made.filter((e) => e.stage !== "enquiry").length, won, lost: lost.length, cancelled: made.filter((e) => e.stage === "cancelled").length, open: made.filter((e) => e.stage === "enquiry" || e.stage === "quoted").length,
      // Only decided bookings count; open ones could still go either way.
      wonPercent: won + lost.length ? Math.round((won / (won + lost.length)) * 100) : null,
      lostReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    },
    expected: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    emptyWeekends: halls.filter((x) => x.status === "active").map((x) => { const days = weekend.filter((d) => !usedBy.get(x.id)?.has(d)); return { hall: x.name, days, free: days.length, outOf: weekend.length }; }),
  };
}

/** The few numbers a manager wants on their first page. */
export async function eventsAtAGlance(ctx: EventCtx, today: string): Promise<{ today: number; next7: number; holds: number; late: number; lateAmount: number; toClose: number }> {
  const events = await loadEvents(ctx.db, ctx.tenantId, { stages: ["enquiry", "quoted", "confirmed", "in_progress", "finished"] });
  const out = { today: 0, next7: 0, holds: 0, late: 0, lateAmount: 0, toClose: 0 };
  const week = addDays(today, 7);
  for (const e of events) {
    if (e.holdExpiresAt && !isLiveStage(e.stage)) out.holds += 1;
    if (e.stage === "finished") out.toClose += 1;
    if (!isLiveStage(e.stage) || !e.startsAt || !e.endsAt) continue;
    const first = localParts(e.startsAt, ctx.timeZone).date;
    const last = localParts(e.endsAt, ctx.timeZone).date;
    if (first <= today && last >= today) out.today += 1;
    else if (first > today && first <= week) out.next7 += 1;
    const late = eventMoney(e, today).stages.filter((s) => s.state === "late").reduce((s, x) => s + x.left, 0);
    if (late > 0) { out.late += 1; out.lateAmount = roundMoney(out.lateAmount + late); }
  }
  return out;
}
