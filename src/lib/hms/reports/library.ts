import type { SupabaseClient } from "@supabase/supabase-js";
import { floorLabelPlain } from "@/lib/hms/floor-label";
import { getBusinessDate, hotelDateTime } from "@/lib/hms/business-date";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { getHousekeepingDailyReport } from "@/lib/hms/housekeeping-reports";
import { stayLinePart } from "@/lib/hms/folio";
import { addDays, daysBetween, eachDate, formatLongDate, hotelDate, hotelDayStart, monthStart } from "@/lib/hms/reports/dates";
import { forecastDocument, getForecastReport } from "@/lib/hms/reports/forecast";
import { fetchAll, getReportTimeZone, getRoomInventory, loadFolioRevenue, loadStays, loadWalkInFb } from "@/lib/hms/reports/load";
import { getManagersReport, managersReportDocument } from "@/lib/hms/reports/managers";
import type { ReportCell, ReportDocument, ReportSection } from "@/lib/hms/reports/model";
import { buildDaySeries, proratedBudget, round2, sumPeriod } from "@/lib/hms/reports/numbers";
import { loadRoomTypeBudgets, loadRoomTypes } from "@/lib/hms/room-type-budgets";
import { customLabelMap, listCustomBookingOptionsSafe } from "@/lib/hms/booking-options";
import { prettifyOptionValue } from "@/lib/hms/booking-options-shared";

/*
 * The standard report library. Each report reads other modules' data and never changes it. A report
 * is a name, who may run it, whether it is for a day or a range, and a function that builds a
 * ReportDocument; the screen, the downloads and the scheduled emails all use that one document.
 */

export type ReportAudience = "finance" | "operations";
export type ReportPeriod = "day" | "range" | "none";
export type ReportGroup = "Management" | "Front desk" | "Money" | "Sales" | "Housekeeping";

export type ReportContext = {
  service: SupabaseClient;
  tenantId: string;
  currency: string;
  hotelName: string;
  timeZone: string;
  /** The calendar date at the hotel. */
  today: string;
  /** The day the hotel is still trading on, which trails the calendar until the night audit closes it. Reports open on this day. */
  businessDate: string;
};
export type ReportParams = { date: string; from: string; to: string };

export type ReportDef = {
  key: string;
  title: string;
  description: string;
  group: ReportGroup;
  audience: ReportAudience;
  period: ReportPeriod;
  build: (ctx: ReportContext, params: ReportParams) => Promise<ReportDocument>;
};

const MAX_RANGE_DAYS = 400;

export async function makeReportContext(service: SupabaseClient, tenantId: string, currency: string, hotelName: string, now = new Date()): Promise<ReportContext> {
  const info = await getBusinessDate(service, tenantId, now);
  return { service, tenantId, currency, hotelName, timeZone: info.timeZone, today: info.today, businessDate: info.businessDate };
}

export function defaultParams(today: string): ReportParams {
  return { date: today, from: monthStart(today), to: today };
}

/** Keeps a range sensible: the right way round and not longer than a little over a year. */
export function clampParams(p: ReportParams): ReportParams {
  const from = p.from <= p.to ? p.from : p.to;
  const to = p.from <= p.to ? p.to : p.from;
  return { date: p.date, from: daysBetween(from, to) > MAX_RANGE_DAYS ? addDays(to, -MAX_RANGE_DAYS) : from, to };
}

const money = (v: number | null): ReportCell => ({ v, kind: "money" });
const num = (v: number | null): ReportCell => ({ v, kind: "number" });
const pct = (v: number | null): ReportCell => ({ v, kind: "percent" });

const STATUS_LABEL: Record<string, string> = {
  confirmed: "Booked",
  checked_in: "In house",
  checked_out: "Checked out",
  cancelled: "Cancelled",
  no_show: "No-show",
};
const SOURCE_LABEL: Record<string, string> = {
  walk_in: "Walk-in",
  phone: "Phone",
  referral: "Referral",
  ota: "Online travel site",
  website: "Website",
  travel_agent: "Travel agent",
  airbnb: "Airbnb",
  e_guest: "E-guest",
  e_commerce: "E-commerce",
};
const SEGMENT_LABEL: Record<string, string> = { transient: "Individual", corporate: "Corporate", group: "Group", government: "Government", wholesale: "Wholesale", hotel_booking: "Hotel booking" };

/**
 * Names for a stay's source and market segment: the standard wording, then the hotel's own options (renamed
 * or switched off included), then a tidy version of the stored key, so a custom value is never dropped or shown raw.
 */
async function optionLabelers(ctx: ReportContext) {
  const custom = await listCustomBookingOptionsSafe(ctx.service, ctx.tenantId);
  const own = { source: customLabelMap(custom, "source"), segment: customLabelMap(custom, "segment") };
  return {
    source: (v: string) => SOURCE_LABEL[v] ?? own.source[v] ?? prettifyOptionValue(v),
    segment: (v: string) => SEGMENT_LABEL[v] ?? own.segment[v] ?? prettifyOptionValue(v),
  };
}

type StayListRow = {
  id: string;
  confirmation_code: string;
  status: string;
  arrival_at: string;
  departure_at: string;
  nights: number;
  adults: number;
  room_type_code: string;
  /** The room type's name from the hotel's room setup (the booking only keeps its id). */
  room_type: string;
  rate_per_night: number | string;
  total_room_charges: number | string;
  source: string;
  market_segment: string;
  room_units: { room_code: string } | { room_code: string }[] | null;
  reservation_guests: { is_primary: boolean; guests: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null }[] | null;
};

const STAY_LIST_SELECT =
  "id,confirmation_code,status,arrival_at,departure_at,nights,adults,room_type_code,rate_per_night,total_room_charges,source,market_segment,room_units!room_unit_id(room_code),reservation_guests(is_primary,guests(first_name,last_name))";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function guestOf(r: StayListRow): string {
  const links = r.reservation_guests ?? [];
  const link = links.find((l) => l.is_primary) ?? links[0];
  const g = one(link?.guests);
  return g ? `${g.first_name} ${g.last_name}`.trim() : "—";
}

const roomOf = (r: StayListRow) => one(r.room_units)?.room_code ?? "Not assigned";
const n = (v: number | string | null | undefined) => {
  const x = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(x) ? x : 0;
};

type TimeRange = { gte?: string; lt?: string };
type StayFilter = { statuses: string[]; arrival?: TimeRange; departure?: TimeRange };

async function listStays(ctx: ReportContext, filter: StayFilter): Promise<StayListRow[]> {
  const [types, rows] = await Promise.all([loadRoomTypes(ctx.service, ctx.tenantId), listStayRows(ctx, filter)]);
  const names = new Map(types.map((t) => [t.id, t.name]));
  return rows.map((r) => ({ ...r, room_type: names.get(r.room_type_code) ?? r.room_type_code }));
}

function listStayRows(ctx: ReportContext, filter: StayFilter) {
  return fetchAll<Omit<StayListRow, "room_type">>((a, b) => {
    let q = ctx.service.schema("hotel").from("reservations").select(STAY_LIST_SELECT).eq("tenant_id", ctx.tenantId).in("status", filter.statuses);
    if (filter.arrival?.gte) q = q.gte("arrival_at", filter.arrival.gte);
    if (filter.arrival?.lt) q = q.lt("arrival_at", filter.arrival.lt);
    if (filter.departure?.gte) q = q.gte("departure_at", filter.departure.gte);
    if (filter.departure?.lt) q = q.lt("departure_at", filter.departure.lt);
    return q.order("arrival_at", { ascending: true }).order("id", { ascending: true }).range(a, b);
  });
}

const dayRange = (date: string): TimeRange => ({ gte: `${date}T00:00:00Z`, lt: `${addDays(date, 1)}T00:00:00Z` });
const spanRange = (from: string, to: string): TimeRange => ({ gte: `${from}T00:00:00Z`, lt: `${addDays(to, 1)}T00:00:00Z` });

type Balance = { charges: number; credits: number; balance: number };

/** What each stay's bill stands at: charges less payments, from lines not voided. */
export async function folioBalances(ctx: ReportContext, ids: string[]): Promise<Map<string, Balance>> {
  const out = new Map<string, Balance>(ids.map((id) => [id, { charges: 0, credits: 0, balance: 0 }]));
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const lines = await fetchAll<{ reservation_id: string; amount: number | string }>((a, b) =>
      ctx.service
        .schema("hotel")
        .from("folio_transactions")
        .select("reservation_id,amount")
        .eq("tenant_id", ctx.tenantId)
        .is("voided_at", null)
        .in("reservation_id", chunk)
        .order("id", { ascending: true })
        .range(a, b),
    );
    for (const l of lines) {
      const row = out.get(l.reservation_id);
      if (!row) continue;
      const amount = n(l.amount);
      if (amount >= 0) row.charges += amount;
      else row.credits += -amount;
      row.balance += amount;
    }
  }
  for (const v of out.values()) {
    v.charges = round2(v.charges);
    v.credits = round2(v.credits);
    v.balance = round2(v.balance);
  }
  return out;
}

function doc(def: Pick<ReportDef, "key" | "title">, ctx: ReportContext, subtitle: string, sections: ReportSection[], notes: string[] = []): ReportDocument {
  return { key: def.key, title: def.title, subtitle, currency: ctx.currency, sections, notes };
}

const rangeText = (p: ReportParams) => (p.from === p.to ? formatLongDate(p.from) : `${formatLongDate(p.from)} to ${formatLongDate(p.to)}`);

/* ---------- Front desk ---------- */

const stayColumns = (extra: ReportSection["columns"]): ReportSection["columns"] => [
  { key: "code", label: "Confirmation", kind: "text" },
  { key: "guest", label: "Guest", kind: "text" },
  { key: "room", label: "Room", kind: "text" },
  { key: "type", label: "Room type", kind: "text" },
  ...extra,
];

const ARRIVALS: ReportDef = {
  key: "arrivals",
  title: "Arrivals",
  description: "Everyone due to arrive on a day, with their room, nights and whether they have checked in.",
  group: "Front desk",
  audience: "operations",
  period: "day",
  async build(ctx, p) {
    const rows = await listStays(ctx, { statuses: ["confirmed", "checked_in", "checked_out"], arrival: dayRange(p.date) });
    const label = await optionLabelers(ctx);
    return doc(
      ARRIVALS,
      ctx,
      formatLongDate(p.date),
      [
        {
          columns: stayColumns([
            { key: "arrival", label: "Arrival time", kind: "text" },
            { key: "nights", label: "Nights", kind: "number" },
            { key: "adults", label: "Adults", kind: "number" },
            { key: "source", label: "Booked through", kind: "text" },
            { key: "status", label: "Status", kind: "text" },
          ]),
          rows: rows.map((r) => ({
            code: r.confirmation_code,
            guest: guestOf(r),
            room: roomOf(r),
            type: r.room_type,
            arrival: r.arrival_at.slice(11, 16),
            nights: num(r.nights),
            adults: num(r.adults),
            source: label.source(r.source),
            status: STATUS_LABEL[r.status] ?? r.status,
          })),
          totals: rows.length ? { code: `${rows.length} arrival${rows.length === 1 ? "" : "s"}`, nights: num(rows.reduce((s, r) => s + r.nights, 0)), adults: num(rows.reduce((s, r) => s + r.adults, 0)) } : undefined,
          emptyMessage: "No arrivals on this day.",
        },
      ],
    );
  },
};

const DEPARTURES: ReportDef = {
  key: "departures",
  title: "Departures",
  description: "Everyone due to leave on a day, and what is still owed on their bill.",
  group: "Front desk",
  audience: "operations",
  period: "day",
  async build(ctx, p) {
    const rows = await listStays(ctx, { statuses: ["checked_in", "checked_out"], departure: dayRange(p.date) });
    const balances = await folioBalances(ctx, rows.map((r) => r.id));
    return doc(
      DEPARTURES,
      ctx,
      formatLongDate(p.date),
      [
        {
          columns: stayColumns([
            { key: "departure", label: "Departure time", kind: "text" },
            { key: "nights", label: "Nights", kind: "number" },
            { key: "status", label: "Status", kind: "text" },
            { key: "balance", label: "Balance on bill", kind: "money" },
          ]),
          rows: rows.map((r) => ({
            code: r.confirmation_code,
            guest: guestOf(r),
            room: roomOf(r),
            type: r.room_type,
            departure: r.departure_at.slice(11, 16),
            nights: num(r.nights),
            status: STATUS_LABEL[r.status] ?? r.status,
            balance: money(balances.get(r.id)?.balance ?? 0),
          })),
          totals: rows.length ? { code: `${rows.length} departure${rows.length === 1 ? "" : "s"}`, balance: money(round2(rows.reduce((s, r) => s + (balances.get(r.id)?.balance ?? 0), 0))) } : undefined,
          emptyMessage: "No departures on this day.",
        },
      ],
      ["Balance on bill is charges less payments. A positive figure is still owed by the guest."],
    );
  },
};

const IN_HOUSE: ReportDef = {
  key: "in-house",
  title: "In-house guests",
  description: "Who is in the hotel right now, with their room, stay dates and bill balance.",
  group: "Front desk",
  audience: "operations",
  period: "none",
  async build(ctx) {
    const rows = await listStays(ctx, { statuses: ["checked_in"] });
    const balances = await folioBalances(ctx, rows.map((r) => r.id));
    const sorted = [...rows].sort((a, b) => roomOf(a).localeCompare(roomOf(b), undefined, { numeric: true }));
    return doc(
      IN_HOUSE,
      ctx,
      `Right now · ${formatLongDate(ctx.today)}`,
      [
        {
          columns: stayColumns([
            { key: "arrival", label: "Arrived", kind: "date" },
            { key: "departure", label: "Leaves", kind: "date" },
            { key: "adults", label: "Adults", kind: "number" },
            { key: "rate", label: "Rate per night", kind: "money" },
            { key: "balance", label: "Balance on bill", kind: "money" },
          ]),
          rows: sorted.map((r) => ({
            code: r.confirmation_code,
            guest: guestOf(r),
            room: roomOf(r),
            type: r.room_type,
            arrival: r.arrival_at.slice(0, 10),
            departure: r.departure_at.slice(0, 10),
            adults: num(r.adults),
            rate: money(n(r.rate_per_night)),
            balance: money(balances.get(r.id)?.balance ?? 0),
          })),
          totals: sorted.length ? { code: `${sorted.length} in house`, adults: num(sorted.reduce((s, r) => s + r.adults, 0)), balance: money(round2(sorted.reduce((s, r) => s + (balances.get(r.id)?.balance ?? 0), 0))) } : undefined,
          emptyMessage: "Nobody is in house.",
        },
      ],
    );
  },
};

const GUEST_LEDGER: ReportDef = {
  key: "guest-ledger",
  title: "Guest ledger",
  description: "Open bills: what in-house guests owe now, and guests who left in the last 30 days with money still owing.",
  group: "Money",
  audience: "finance",
  period: "none",
  async build(ctx) {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const inHouse = await listStays(ctx, { statuses: ["checked_in"] });
    const left = await listStays(ctx, { statuses: ["checked_out"], departure: { gte: since } });
    const balances = await folioBalances(ctx, [...inHouse, ...left].map((r) => r.id));
    const cols = stayColumns([
      { key: "dates", label: "Stay", kind: "text" },
      { key: "charges", label: "Charges", kind: "money" },
      { key: "paid", label: "Paid", kind: "money" },
      { key: "balance", label: "Balance", kind: "money" },
    ]);
    const section = (title: string, list: StayListRow[], onlyOwing: boolean): ReportSection => {
      const shown = list.filter((r) => !onlyOwing || (balances.get(r.id)?.balance ?? 0) > 0.009);
      return {
        title,
        columns: cols,
        rows: shown.map((r) => {
          const b = balances.get(r.id)!;
          return { code: r.confirmation_code, guest: guestOf(r), room: roomOf(r), type: r.room_type, dates: `${r.arrival_at.slice(5, 10)} to ${r.departure_at.slice(5, 10)}`, charges: money(b.charges), paid: money(b.credits), balance: money(b.balance) };
        }),
        totals: shown.length
          ? { code: "Total", charges: money(round2(shown.reduce((s, r) => s + balances.get(r.id)!.charges, 0))), paid: money(round2(shown.reduce((s, r) => s + balances.get(r.id)!.credits, 0))), balance: money(round2(shown.reduce((s, r) => s + balances.get(r.id)!.balance, 0))) }
          : undefined,
        emptyMessage: onlyOwing ? "Nobody who left recently still owes money." : "Nobody is in house.",
      };
    };
    return doc(GUEST_LEDGER, ctx, `Right now · ${formatLongDate(ctx.today)}`, [section("In-house guests", inHouse, false), section("Checked out, still owing", left, true)], [
      "Balance is charges less payments on each guest's bill. A positive balance is owed to the hotel; a negative one is the guest's credit.",
    ]);
  },
};

/* ---------- Money ---------- */

const CASHIER: ReportDef = {
  key: "cashier",
  title: "Cashier report",
  description: "Payments taken and refunds paid by day and by method, and the cash drawers opened and closed.",
  group: "Money",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const lines = await fetchAll<{ kind: string; method: string; amount: number | string; created_at: string; pos_terminal_name: string | null; metadata: { depositMethod?: string } | null; posted_by: string | null }>((a, b) =>
      ctx.service
        .schema("hotel")
        .from("folio_transactions")
        .select("kind,method,amount,created_at,pos_terminal_name,metadata,posted_by")
        .eq("tenant_id", ctx.tenantId)
        .is("voided_at", null)
        .in("kind", ["payment", "refund"])
        .gte("created_at", hotelDayStart(p.from, ctx.timeZone))
        .lt("created_at", hotelDayStart(addDays(p.to, 1), ctx.timeZone))
        .order("id", { ascending: true })
        .range(a, b),
    );
    const fb = await fetchAll<{ settlement_method: string; subtotal: number | string; closed_at: string }>((a, b) =>
      ctx.service
        .schema("hotel")
        .from("fb_orders")
        .select("settlement_method,subtotal,closed_at")
        .eq("tenant_id", ctx.tenantId)
        .eq("status", "closed")
        .in("settlement_method", ["cash", "card", "pos"])
        .gte("closed_at", hotelDayStart(p.from, ctx.timeZone))
        .lt("closed_at", hotelDayStart(addDays(p.to, 1), ctx.timeZone))
        .order("id", { ascending: true })
        .range(a, b),
    );
    // A deposit counts as what the guest really handed over (cash, card machine...), so the cash here matches the drawers.
    // It counts on the day it goes on the bill.
    const paidWith = (l: { method: string; metadata: { depositMethod?: string } | null }) => (l.method === "deposit" ? l.metadata?.depositMethod || "deposit" : l.method);
    const bucket = (method: string) => (method === "cash" ? "cash" : method === "card" || method === "pos" ? "card" : "other");
    type Day = { cash: number; card: number; other: number; refunds: number };
    const days = new Map<string, Day>(eachDate(p.from, p.to).map((d) => [d, { cash: 0, card: 0, other: 0, refunds: 0 }]));
    const methods = new Map<string, { count: number; total: number }>();
    // Card machine payments by machine; payments with no machine (older ones, or a hotel with none set up) are grouped apart.
    const terminals = new Map<string, { count: number; total: number }>();
    // Who took each payment, by person.
    const people = await getDepartmentLoginsForTenant(ctx.tenantId, { includeSuspended: true }).catch(() => []);
    const nameOf = new Map(people.map((x) => [x.userId, x.fullName]));
    const byPerson = new Map<string, { cash: number; card: number; other: number; refunds: number; count: number }>();
    for (const l of lines) {
      const day = days.get(hotelDate(l.created_at, ctx.timeZone));
      const amount = Math.abs(n(l.amount));
      if (!day) continue;
      const method = paidWith(l);
      {
        const who = l.posted_by ? nameOf.get(l.posted_by) ?? "Owner or admin" : "Not recorded";
        const person = byPerson.get(who) ?? { cash: 0, card: 0, other: 0, refunds: 0, count: 0 };
        if (l.kind === "refund") person.refunds += amount;
        else person[bucket(method)] += amount;
        person.count += 1;
        byPerson.set(who, person);
      }
      if (l.kind === "refund") day.refunds += amount;
      else day[bucket(method)] += amount;
      const key = l.kind === "refund" ? `Refund (${method})` : l.method === "deposit" && method !== "deposit" ? `deposit (${method})` : method;
      const m = methods.get(key) ?? { count: 0, total: 0 };
      m.count += 1;
      m.total += amount;
      methods.set(key, m);
      // A deposit taken on a card machine counts here too, once it is on the bill.
      if (l.kind !== "refund" && method === "pos") {
        const tKey = l.pos_terminal_name?.trim() || "No machine recorded";
        const t = terminals.get(tKey) ?? { count: 0, total: 0 };
        t.count += 1;
        t.total += amount;
        terminals.set(tKey, t);
      }
    }
    for (const o of fb) {
      const day = days.get(hotelDate(o.closed_at, ctx.timeZone));
      if (!day) continue;
      day[bucket(o.settlement_method)] += n(o.subtotal);
      const key = `Outlet sales (${o.settlement_method})`;
      const m = methods.get(key) ?? { count: 0, total: 0 };
      m.count += 1;
      m.total += n(o.subtotal);
      methods.set(key, m);
    }
    const dayRows = [...days.entries()].filter(([, d]) => d.cash + d.card + d.other + d.refunds > 0);
    type SessionRow = { opened_at: string; closed_at: string | null; opening_balance: number | string; expected_balance: number | string | null; closing_balance: number | string | null; variance: number | string | null; opened_by?: string | null; opened_by_name?: string | null; closed_by_name?: string | null };
    const loadSessions = (columns: string) =>
      fetchAll<SessionRow>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("cash_float_sessions")
          .select(columns)
          .eq("tenant_id", ctx.tenantId)
          .gte("opened_at", hotelDayStart(p.from, ctx.timeZone))
          .lt("opened_at", hotelDayStart(addDays(p.to, 1), ctx.timeZone))
          .order("opened_at", { ascending: true })
          .range(a, b),
      );
    // The name columns arrive with the Phase 3 migration; until then the drawers list without a cashier.
    const sessions = await loadSessions("opened_at,closed_at,opening_balance,expected_balance,closing_balance,variance,opened_by,opened_by_name,closed_by_name").catch(() =>
      loadSessions("opened_at,closed_at,opening_balance,expected_balance,closing_balance,variance"),
    );
    const tot = dayRows.reduce((s, [, d]) => ({ cash: s.cash + d.cash, card: s.card + d.card, other: s.other + d.other, refunds: s.refunds + d.refunds }), { cash: 0, card: 0, other: 0, refunds: 0 });
    return doc(
      CASHIER,
      ctx,
      rangeText(p),
      [
        {
          title: "By day",
          columns: [
            { key: "date", label: "Date", kind: "date" },
            { key: "cash", label: "Cash in", kind: "money" },
            { key: "card", label: "Card and POS in", kind: "money" },
            { key: "other", label: "Other in (bank, company)", kind: "money" },
            { key: "refunds", label: "Refunds paid out", kind: "money" },
            { key: "net", label: "Net", kind: "money" },
          ],
          rows: dayRows.map(([date, d]) => ({ date, cash: money(round2(d.cash)), card: money(round2(d.card)), other: money(round2(d.other)), refunds: money(round2(d.refunds)), net: money(round2(d.cash + d.card + d.other - d.refunds)) })),
          totals: dayRows.length ? { date: "Total", cash: money(round2(tot.cash)), card: money(round2(tot.card)), other: money(round2(tot.other)), refunds: money(round2(tot.refunds)), net: money(round2(tot.cash + tot.card + tot.other - tot.refunds)) } : undefined,
          emptyMessage: "No payments or refunds in this period.",
        },
        {
          title: "By method",
          columns: [
            { key: "method", label: "Method", kind: "text" },
            { key: "count", label: "Payments", kind: "number" },
            { key: "total", label: "Amount", kind: "money" },
          ],
          rows: [...methods.entries()].sort((a, b) => b[1].total - a[1].total).map(([method, m]) => ({ method, count: num(m.count), total: money(round2(m.total)) })),
          emptyMessage: "No payments or refunds in this period.",
        },
        {
          title: "By cashier",
          columns: [
            { key: "who", label: "Cashier", kind: "text" },
            { key: "count", label: "Payments and refunds", kind: "number" },
            { key: "cash", label: "Cash in", kind: "money" },
            { key: "card", label: "Card and POS in", kind: "money" },
            { key: "other", label: "Other in", kind: "money" },
            { key: "refunds", label: "Refunds paid out", kind: "money" },
          ],
          rows: [...byPerson.entries()]
            .sort((a, b) => b[1].cash + b[1].card + b[1].other - (a[1].cash + a[1].card + a[1].other))
            .map(([who, x]) => ({ who, count: num(x.count), cash: money(round2(x.cash)), card: money(round2(x.card)), other: money(round2(x.other)), refunds: money(round2(x.refunds)) })),
          emptyMessage: "No payments or refunds in this period.",
        },
        {
          title: "Card machines",
          columns: [
            { key: "terminal", label: "Card machine", kind: "text" },
            { key: "count", label: "Payments", kind: "number" },
            { key: "total", label: "Amount", kind: "money" },
          ],
          rows: [...terminals.entries()].sort((a, b) => b[1].total - a[1].total).map(([terminal, t]) => ({ terminal, count: num(t.count), total: money(round2(t.total)) })),
          emptyMessage: "No card machine payments in this period.",
        },
        {
          title: "Cash drawers",
          columns: [
            { key: "cashier", label: "Cashier", kind: "text" },
            { key: "opened", label: "Opened", kind: "text" },
            { key: "closed", label: "Closed", kind: "text" },
            { key: "opening", label: "Opening cash", kind: "money" },
            { key: "expected", label: "Expected", kind: "money" },
            { key: "counted", label: "Counted", kind: "money" },
            { key: "variance", label: "Difference", kind: "money" },
          ],
          rows: sessions.map((s) => ({
            cashier: s.opened_by_name || (s.opened_by ? nameOf.get(s.opened_by) : null) || "Not recorded",
            opened: hotelDateTime(s.opened_at, ctx.timeZone),
            closed: s.closed_at ? hotelDateTime(s.closed_at, ctx.timeZone) : "Still open",
            opening: money(n(s.opening_balance)),
            expected: money(s.expected_balance == null ? null : n(s.expected_balance)),
            counted: money(s.closing_balance == null ? null : n(s.closing_balance)),
            variance: money(s.variance == null ? null : n(s.variance)),
          })),
          emptyMessage: "No cash drawers were opened in this period.",
        },
      ],
      ["A deposit counts under the way it was paid (cash, card machine or bank), on the day it went on the guest's bill. Bills settled to a company are shown as Other. Outlet sales are closed restaurant and bar bills paid in cash, by card or by POS at the outlet; room-charged bills are already on guests' bills."],
    );
  },
};

const TAX: ReportDef = {
  key: "tax",
  title: "Tax collected",
  description: "VAT, state levy, stamp levy and service charge posted on rooms, day by day.",
  group: "Money",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const lines = await loadFolioRevenue(ctx.service, ctx.tenantId, p.from, p.to, ctx.timeZone);
    type D = { vat: number; state: number; stamp: number; service: number };
    const days = new Map<string, D>();
    for (const l of lines) {
      if (l.department !== "rooms" || (l.kind !== "charge" && l.kind !== "discount")) continue;
      const part = stayLinePart({ metadata: l.metadata ?? {}, reference: l.reference ?? null, description: l.description ?? null });
      const key = part === "vat" ? "vat" : part === "state_levy" ? "state" : part === "stamp_levy" ? "stamp" : part === "service_charge" ? "service" : null;
      if (!key) continue;
      const date = hotelDate(l.created_at, ctx.timeZone);
      const d = days.get(date) ?? { vat: 0, state: 0, stamp: 0, service: 0 };
      d[key] += (l.kind === "charge" ? 1 : -1) * Math.abs(n(l.amount));
      days.set(date, d);
    }
    const rows = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
    const t = rows.reduce((s, [, d]) => ({ vat: s.vat + d.vat, state: s.state + d.state, stamp: s.stamp + d.stamp, service: s.service + d.service }), { vat: 0, state: 0, stamp: 0, service: 0 });
    return doc(
      TAX,
      ctx,
      rangeText(p),
      [
        {
          columns: [
            { key: "date", label: "Date posted", kind: "date" },
            { key: "vat", label: "VAT", kind: "money" },
            { key: "state", label: "State levy", kind: "money" },
            { key: "stamp", label: "Stamp levy", kind: "money" },
            { key: "gov", label: "Owed to government", kind: "money" },
            { key: "service", label: "Service charge (hotel's)", kind: "money" },
          ],
          rows: rows.map(([date, d]) => ({ date, vat: money(round2(d.vat)), state: money(round2(d.state)), stamp: money(round2(d.stamp)), gov: money(round2(d.vat + d.state + d.stamp)), service: money(round2(d.service)) })),
          totals: rows.length ? { date: "Total", vat: money(round2(t.vat)), state: money(round2(t.state)), stamp: money(round2(t.stamp)), gov: money(round2(t.vat + t.state + t.stamp)), service: money(round2(t.service)) } : undefined,
          emptyMessage: "No room taxes were posted in this period.",
        },
      ],
      ["Taxes are posted when a stay is checked in, so each day shows what was posted that day. For the monthly returns, use Accounts, Tax reports."],
    );
  },
};

const REVENUE_BY_DEPARTMENT: ReportDef = {
  key: "revenue",
  title: "Revenue by department",
  description: "Rooms sold, occupancy, ADR, RevPAR and revenue for rooms, food and beverage and other departments, day by day.",
  group: "Management",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const [{ total: roomCount, outOfOrder }, stays, folio, walkIn] = await Promise.all([
      getRoomInventory(ctx.service, ctx.tenantId),
      loadStays(ctx.service, ctx.tenantId, p.from, p.to),
      loadFolioRevenue(ctx.service, ctx.tenantId, p.from, p.to, ctx.timeZone),
      loadWalkInFb(ctx.service, ctx.tenantId, p.from, p.to, ctx.timeZone),
    ]);
    const series = buildDaySeries({ dates: eachDate(p.from, p.to), roomCount, outOfOrder, stays, folio, walkIn, today: ctx.today, dateOf: (i) => hotelDate(i, ctx.timeZone) });
    const row = (date: string) => {
      const f = sumPeriod(series, date, date);
      return { date, sold: num(f.roomsSold), occ: pct(f.occupancy), adr: money(f.adr), revpar: money(f.revpar), rooms: money(f.roomsRevenue), fb: money(f.fbRevenue), other: money(round2(f.otherRevenue + f.unclassifiedRevenue)), total: money(f.totalRevenue) };
    };
    const all = sumPeriod(series, p.from, p.to);
    return doc(
      REVENUE_BY_DEPARTMENT,
      ctx,
      rangeText(p),
      [
        {
          columns: [
            { key: "date", label: "Date", kind: "date" },
            { key: "sold", label: "Rooms sold", kind: "number" },
            { key: "occ", label: "Occupancy", kind: "percent" },
            { key: "adr", label: "ADR", kind: "money" },
            { key: "revpar", label: "RevPAR", kind: "money" },
            { key: "rooms", label: "Rooms revenue", kind: "money" },
            { key: "fb", label: "Food and beverage", kind: "money" },
            { key: "other", label: "Other", kind: "money" },
            { key: "total", label: "Total revenue", kind: "money" },
          ],
          rows: eachDate(p.from, p.to).map(row),
          totals: { date: "Total", sold: num(all.roomsSold), occ: pct(all.occupancy), adr: money(all.adr), revpar: money(all.revpar), rooms: money(all.roomsRevenue), fb: money(all.fbRevenue), other: money(round2(all.otherRevenue + all.unclassifiedRevenue)), total: money(all.totalRevenue) },
        },
      ],
      ["Worked out the same way as the manager's report: room revenue is each stay's room charge shared over its nights; other revenue is bill lines and walk-in outlet sales on the day posted."],
    );
  },
};

const ROOM_TYPES: ReportDef = {
  key: "room-types",
  title: "Room revenue by room type",
  description: "Room nights, room revenue and ADR for each room type, against its budget.",
  group: "Management",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const [types, stays, folio] = await Promise.all([
      loadRoomTypes(ctx.service, ctx.tenantId),
      loadStays(ctx.service, ctx.tenantId, p.from, p.to),
      loadFolioRevenue(ctx.service, ctx.tenantId, p.from, p.to, ctx.timeZone),
    ]);
    // Budgets are read on their own so the report still opens before the budgets table has been added.
    let budgets = new Map<string, Map<string, number>>();
    let budgetsRead = true;
    try {
      budgets = await loadRoomTypeBudgets(ctx.service, ctx.tenantId, monthStart(p.from), monthStart(p.to));
    } catch {
      budgetsRead = false;
    }
    const dates = eachDate(p.from, p.to);
    const names = new Map(types.map((t) => [t.id, t.name]));
    const ids = [...types.map((t) => t.id), ...[...new Set(stays.map((s) => s.room_type_code ?? "").filter((c) => c && !names.has(c)))]];
    // The same sums as Revenue by department, one room type at a time, so the two reports agree.
    const figures = (some: typeof stays, lines: typeof folio) =>
      sumPeriod(buildDaySeries({ dates, roomCount: 0, stays: some, folio: lines, walkIn: [], today: ctx.today, dateOf: (i) => hotelDate(i, ctx.timeZone) }), p.from, p.to);
    const typeOfStay = new Map(stays.map((s) => [s.id, s.room_type_code ?? ""]));
    const all = figures(stays, folio);
    const rows = ids.map((id) => {
      const f = figures(
        stays.filter((s) => (s.room_type_code ?? "") === id),
        folio.filter((l) => l.reservation_id != null && typeOfStay.get(l.reservation_id) === id),
      );
      const nights = f.roomsSold;
      const revenue = f.roomsRevenue;
      const monthly = budgets.get(id);
      const budget = monthly && monthly.size > 0 ? proratedBudget(monthly, p.from, p.to) : null;
      return { id, name: names.get(id) ?? `${id} (no longer in room setup)`, nights, revenue, adr: f.adr, budget };
    });
    const totalNights = all.roomsSold;
    const totalRevenue = all.roomsRevenue;
    // Room charges on a stay outside these dates, or on a booking with no room type.
    const restNights = totalNights - rows.reduce((s, r) => s + r.nights, 0);
    const restRevenue = round2(totalRevenue - rows.reduce((s, r) => s + r.revenue, 0));
    if (restNights !== 0 || Math.abs(restRevenue) >= 1) {
      rows.push({ id: "", name: "Other room charges", nights: restNights, revenue: restRevenue, adr: null, budget: null });
    }
    const anyBudget = rows.some((r) => r.budget != null);
    const totalBudget = anyBudget ? round2(rows.reduce((s, r) => s + (r.budget ?? 0), 0)) : null;
    const versus = (actual: number, budget: number | null) =>
      budget == null ? "No budget set" : `${actual - budget >= 0 ? "+" : ""}${Math.round(actual - budget).toLocaleString("en-GB")} (${budget > 0 ? Math.round((actual / budget) * 100) : 0}% of budget)`;
    return doc(
      ROOM_TYPES,
      ctx,
      rangeText(p),
      [
        {
          columns: [
            { key: "type", label: "Room type", kind: "text" },
            { key: "nights", label: "Room nights sold", kind: "number" },
            { key: "revenue", label: "Room revenue", kind: "money" },
            { key: "adr", label: "ADR", kind: "money" },
            { key: "budget", label: "Budget", kind: "text" },
            { key: "vs", label: "Against budget", kind: "text" },
          ],
          rows: rows.map((r) => ({ type: r.name, nights: num(r.nights), revenue: money(r.revenue), adr: money(r.adr), budget: r.budget == null ? "No budget set" : r.budget.toLocaleString("en-GB", { maximumFractionDigits: 0 }), vs: versus(r.revenue, r.budget) })),
          totals: rows.length ? { type: "Total", nights: num(totalNights), revenue: money(totalRevenue), adr: money(all.adr), budget: totalBudget == null ? "No budget set" : totalBudget.toLocaleString("en-GB", { maximumFractionDigits: 0 }), vs: versus(totalRevenue, totalBudget) } : undefined,
          emptyMessage: "No room types are set up for this hotel.",
        },
      ],
      [
        "Room revenue is each stay's room charge after booking discounts, before tax, shared over its nights, plus extra nights and other room charges on guests' bills. The total matches Rooms in Revenue by department.",
        "Nights a guest stays past their departure day count as sold. The charge for them counts on the day it is put on the bill.",
        "ADR is the average price of a room night. It leaves out other room charges, such as a late check-out fee.",
        ...(restNights !== 0 || Math.abs(restRevenue) >= 1 ? ["Other room charges are for stays outside these dates, or bookings with no room type."] : []),
        "Budgets are set in Accounts, Budgets, under Room type budgets, and spread evenly over the days of each month.",
        ...(budgetsRead ? [] : ["Room type budgets could not be read, so none are shown."]),
      ],
    );
  },
};

/* ---------- Sales ---------- */

const FB_SALES: ReportDef = {
  key: "fb-sales",
  title: "Food and beverage sales",
  description: "Closed restaurant, bar and room-service bills by outlet, by day and the best-selling items.",
  group: "Sales",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const [orders, outlets] = await Promise.all([
      fetchAll<{ id: string; outlet_id: string; subtotal: number | string; settlement_method: string; closed_at: string }>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("fb_orders")
          .select("id,outlet_id,subtotal,settlement_method,closed_at")
          .eq("tenant_id", ctx.tenantId)
          .eq("status", "closed")
          .gte("closed_at", hotelDayStart(p.from, ctx.timeZone))
          .lt("closed_at", hotelDayStart(addDays(p.to, 1), ctx.timeZone))
          .order("id", { ascending: true })
          .range(a, b),
      ),
      ctx.service.schema("hotel").from("fb_outlets").select("id,name").eq("tenant_id", ctx.tenantId),
    ]);
    const outletName = new Map((outlets.data ?? []).map((o) => [o.id as string, o.name as string]));
    const byOutlet = new Map<string, { orders: number; sales: number; room: number }>();
    const byDay = new Map<string, { orders: number; sales: number }>();
    for (const o of orders) {
      const sales = n(o.subtotal);
      const name = outletName.get(o.outlet_id) ?? "Outlet";
      const a = byOutlet.get(name) ?? { orders: 0, sales: 0, room: 0 };
      a.orders += 1;
      a.sales += sales;
      if (o.settlement_method === "room_charge") a.room += sales;
      byOutlet.set(name, a);
      const d = hotelDate(o.closed_at, ctx.timeZone);
      const day = byDay.get(d) ?? { orders: 0, sales: 0 };
      day.orders += 1;
      day.sales += sales;
      byDay.set(d, day);
    }
    const items = new Map<string, { qty: number; sales: number }>();
    for (let i = 0; i < orders.length; i += 200) {
      const lines = await fetchAll<{ name_snapshot: string; price_snapshot: number | string; quantity: number; kitchen_status: string }>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("fb_order_items")
          .select("name_snapshot,price_snapshot,quantity,kitchen_status")
          .eq("tenant_id", ctx.tenantId)
          .in("order_id", orders.slice(i, i + 200).map((o) => o.id))
          .order("id", { ascending: true })
          .range(a, b),
      );
      for (const l of lines) {
        if (l.kitchen_status === "voided") continue;
        const it = items.get(l.name_snapshot) ?? { qty: 0, sales: 0 };
        it.qty += l.quantity;
        it.sales += n(l.price_snapshot) * l.quantity;
        items.set(l.name_snapshot, it);
      }
    }
    const total = orders.reduce((s, o) => s + n(o.subtotal), 0);
    return doc(
      FB_SALES,
      ctx,
      rangeText(p),
      [
        {
          title: "By outlet",
          columns: [
            { key: "outlet", label: "Outlet", kind: "text" },
            { key: "orders", label: "Bills", kind: "number" },
            { key: "avg", label: "Average bill", kind: "money" },
            { key: "room", label: "Charged to rooms", kind: "money" },
            { key: "sales", label: "Sales", kind: "money" },
          ],
          rows: [...byOutlet.entries()].sort((a, b) => b[1].sales - a[1].sales).map(([outlet, a]) => ({ outlet, orders: num(a.orders), avg: money(a.orders ? round2(a.sales / a.orders) : null), room: money(round2(a.room)), sales: money(round2(a.sales)) })),
          totals: orders.length ? { outlet: "Total", orders: num(orders.length), avg: money(round2(total / orders.length)), room: money(round2([...byOutlet.values()].reduce((s, a) => s + a.room, 0))), sales: money(round2(total)) } : undefined,
          emptyMessage: "No bills were closed in this period.",
        },
        {
          title: "By day",
          columns: [
            { key: "date", label: "Date", kind: "date" },
            { key: "orders", label: "Bills", kind: "number" },
            { key: "sales", label: "Sales", kind: "money" },
          ],
          rows: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, orders: num(d.orders), sales: money(round2(d.sales)) })),
          emptyMessage: "No bills were closed in this period.",
        },
        {
          title: "Best-selling items (top 25)",
          columns: [
            { key: "item", label: "Item", kind: "text" },
            { key: "qty", label: "Sold", kind: "number" },
            { key: "sales", label: "Sales", kind: "money" },
          ],
          rows: [...items.entries()].sort((a, b) => b[1].sales - a[1].sales).slice(0, 25).map(([item, it]) => ({ item, qty: num(it.qty), sales: money(round2(it.sales)) })),
          emptyMessage: "No items were sold in this period.",
        },
      ],
      ["Sales are the subtotals of closed bills, including bills charged to a room. They are the outlets' own sales, so they will not match the revenue-by-department report, which counts room-charged bills on the guest's bill."],
    );
  },
};

const ROOM_SERVICE_ORDERS: ReportDef = {
  key: "room-service-orders",
  title: "Room service orders",
  description: "Orders guests placed from their room: how many, their value, how long from accepted to delivered, and which were declined and why.",
  group: "Sales",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const from = hotelDayStart(p.from, ctx.timeZone);
    const to = hotelDayStart(addDays(p.to, 1), ctx.timeZone);
    type O = {
      id: string;
      order_number: number | string | null;
      tab_label: string | null;
      status: string;
      subtotal: number | string;
      created_at: string;
      guest_accepted_at: string | null;
      served_at: string | null;
      guest_rejected_reason: string | null;
      guest_payment: string | null;
      settlement_method: string | null;
    };
    let orders: O[] = [];
    let readFailed = false;
    try {
      orders = await fetchAll<O>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("fb_orders")
          .select("id,order_number,tab_label,status,subtotal,created_at,guest_accepted_at,served_at,guest_rejected_reason,guest_payment,settlement_method")
          .eq("tenant_id", ctx.tenantId)
          .eq("source", "guest_room")
          .gte("created_at", from)
          .lt("created_at", to)
          .order("created_at", { ascending: true })
          .range(a, b),
      );
    } catch {
      readFailed = true;
    }

    // Who accepted or declined each order, and when, from the activity log.
    type Log = { action: string; entity_id: string | null; actor_name: string | null; created_at: string; after_state: Record<string, unknown> | null };
    const logs = new Map<string, { accepted?: Log; declined?: Log }>();
    for (let i = 0; i < orders.length; i += 100) {
      const rows = await fetchAll<Log>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("audit_logs")
          .select("action,entity_id,actor_name,created_at,after_state")
          .eq("tenant_id", ctx.tenantId)
          .in("action", ["room_order_accepted", "room_order_declined"])
          .in("entity_id", orders.slice(i, i + 100).map((o) => o.id))
          .order("created_at", { ascending: true })
          .range(a, b),
      ).catch(() => [] as Log[]);
      for (const l of rows) {
        if (!l.entity_id) continue;
        const x = logs.get(l.entity_id) ?? {};
        if (l.action === "room_order_accepted") x.accepted ??= l;
        else x.declined ??= l;
        logs.set(l.entity_id, x);
      }
    }

    const minutesBetween = (a: string | null | undefined, b: string | null | undefined) => {
      if (!a || !b) return null;
      const m = (new Date(b).getTime() - new Date(a).getTime()) / 60_000;
      return Number.isFinite(m) && m >= 0 && m < 24 * 60 ? m : null;
    };
    const average = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, m) => s + m, 0) / xs.length) : null);
    const acceptedAt = (o: O) => o.guest_accepted_at ?? logs.get(o.id)?.accepted?.created_at ?? null;
    const declined = orders.filter((o) => o.status === "voided");
    const live = orders.filter((o) => o.status !== "voided");
    const delivered = live.filter((o) => o.served_at);
    const value = (list: O[]) => round2(list.reduce((s, o) => s + n(o.subtotal), 0));
    const toAccept = orders.map((o) => minutesBetween(o.created_at, acceptedAt(o))).filter((m): m is number => m != null);
    const toDeliver = delivered.map((o) => minutesBetween(acceptedAt(o), o.served_at)).filter((m): m is number => m != null);
    const minutesText = (m: number | null) => (m == null ? "None yet" : `${m} minute${m === 1 ? "" : "s"}`);

    const byDay = new Map<string, { orders: number; value: number; delivered: number; declined: number }>();
    for (const o of orders) {
      const d = hotelDate(o.created_at, ctx.timeZone);
      const day = byDay.get(d) ?? { orders: 0, value: 0, delivered: 0, declined: 0 };
      day.orders += 1;
      if (o.status === "voided") day.declined += 1;
      else day.value += n(o.subtotal);
      if (o.served_at && o.status !== "voided") day.delivered += 1;
      byDay.set(d, day);
    }

    const reasons = new Map<string, number>();
    for (const o of declined) {
      const r = o.guest_rejected_reason?.trim() || "No reason recorded";
      reasons.set(r, (reasons.get(r) ?? 0) + 1);
    }

    const PAYMENT: Record<string, string> = { room: "Charge to room", on_delivery: "Pay on delivery" };
    const byPayment = new Map<string, { orders: number; value: number }>();
    for (const o of live) {
      const k = PAYMENT[o.guest_payment ?? ""] ?? "Not recorded";
      const x = byPayment.get(k) ?? { orders: 0, value: 0 };
      x.orders += 1;
      x.value += n(o.subtotal);
      byPayment.set(k, x);
    }

    const stillOpen = live.filter((o) => !o.served_at).length;
    return doc(
      ROOM_SERVICE_ORDERS,
      ctx,
      rangeText(p),
      [
        {
          title: "Summary",
          columns: [
            { key: "measure", label: "Measure", kind: "text" },
            { key: "value", label: "In this period", kind: "text" },
          ],
          rows: [
            { measure: "Orders placed from rooms", value: String(orders.length) },
            { measure: "Value of orders (declined left out)", value: value(live).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
            { measure: "Delivered", value: String(delivered.length) },
            { measure: "Not delivered yet", value: String(stillOpen) },
            { measure: "Declined", value: String(declined.length) },
            { measure: "Average wait for staff to accept", value: minutesText(average(toAccept)) },
            { measure: "Average time from accepted to delivered", value: minutesText(average(toDeliver)) },
          ],
        },
        {
          title: "By day",
          columns: [
            { key: "date", label: "Date", kind: "date" },
            { key: "orders", label: "Orders", kind: "number" },
            { key: "delivered", label: "Delivered", kind: "number" },
            { key: "declined", label: "Declined", kind: "number" },
            { key: "value", label: "Value", kind: "money" },
          ],
          rows: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, orders: num(d.orders), delivered: num(d.delivered), declined: num(d.declined), value: money(round2(d.value)) })),
          totals: orders.length ? { date: "Total", orders: num(orders.length), delivered: num(delivered.length), declined: num(declined.length), value: money(value(live)) } : undefined,
          emptyMessage: "No orders were placed from rooms in this period.",
        },
        {
          title: "How guests chose to pay",
          columns: [
            { key: "how", label: "Payment choice", kind: "text" },
            { key: "orders", label: "Orders", kind: "number" },
            { key: "value", label: "Value", kind: "money" },
          ],
          rows: [...byPayment.entries()].sort((a, b) => b[1].value - a[1].value).map(([how, x]) => ({ how, orders: num(x.orders), value: money(round2(x.value)) })),
          emptyMessage: "No orders were placed from rooms in this period.",
        },
        {
          title: "Why orders were declined",
          columns: [
            { key: "reason", label: "Reason given to the guest", kind: "text" },
            { key: "count", label: "Orders", kind: "number" },
          ],
          rows: [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count: num(count) })),
          emptyMessage: "No orders were declined in this period.",
        },
        {
          title: "Declined orders",
          columns: [
            { key: "when", label: "Placed", kind: "text" },
            { key: "order", label: "Order", kind: "text" },
            { key: "room", label: "Room", kind: "text" },
            { key: "value", label: "Value", kind: "money" },
            { key: "reason", label: "Reason", kind: "text" },
            { key: "by", label: "Declined by", kind: "text" },
          ],
          rows: declined.map((o) => ({
            when: `${hotelDate(o.created_at, ctx.timeZone)} ${new Date(o.created_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: ctx.timeZone })}`,
            order: o.order_number != null ? `#${o.order_number}` : "—",
            room: o.tab_label ?? "—",
            value: money(n(o.subtotal)),
            reason: o.guest_rejected_reason?.trim() || "No reason recorded",
            by: logs.get(o.id)?.declined?.actor_name || "Not recorded",
          })),
          emptyMessage: "No orders were declined in this period.",
        },
      ],
      [
        "Orders are counted on the day the guest placed them. Value is the order total before any service charge or tax on the bill; declined orders are left out of it.",
        "Accepted to delivered runs from when staff accepted the order (or when it went straight to the kitchen) to when it was marked delivered.",
        ...(readFailed ? ["Room orders could not be read. The room service migrations may not have run yet."] : []),
      ],
    );
  },
};

const CANCELLATIONS: ReportDef = {
  key: "cancellations",
  title: "Cancellations and no-shows",
  description: "Bookings that did not happen, with the room revenue that was at stake.",
  group: "Sales",
  audience: "operations",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const rows = await listStays(ctx, { statuses: ["cancelled", "no_show"], arrival: spanRange(p.from, p.to) });
    const at = rows.reduce((s, r) => s + n(r.total_room_charges), 0);
    // The cancel date is read on its own so the report still opens if the column hasn't been added yet.
    const cancelledOn = new Map<string, string>();
    try {
      for (let i = 0; i < rows.length; i += 100) {
        const { data, error } = await ctx.service
          .schema("hotel")
          .from("reservations")
          .select("id,cancelled_at")
          .eq("tenant_id", ctx.tenantId)
          .in("id", rows.slice(i, i + 100).map((r) => r.id));
        if (error) throw error;
        for (const d of (data ?? []) as { id: string; cancelled_at: string | null }[]) if (d.cancelled_at) cancelledOn.set(d.id, hotelDate(d.cancelled_at, ctx.timeZone));
      }
    } catch {
      cancelledOn.clear();
    }
    const sourceLabel = (await optionLabelers(ctx)).source;
    return doc(CANCELLATIONS, ctx, `Arrivals ${rangeText(p)}`, [
      {
        columns: stayColumns([
          { key: "arrival", label: "Was due", kind: "date" },
          { key: "cancelledOn", label: "Cancelled on", kind: "text" },
          { key: "nights", label: "Nights", kind: "number" },
          { key: "source", label: "Booked through", kind: "text" },
          { key: "status", label: "What happened", kind: "text" },
          { key: "at", label: "Room revenue at stake", kind: "money" },
        ]),
        rows: rows.map((r) => ({ code: r.confirmation_code, guest: guestOf(r), room: roomOf(r), type: r.room_type, arrival: r.arrival_at.slice(0, 10), cancelledOn: cancelledOn.get(r.id) ?? "Not recorded", nights: num(r.nights), source: sourceLabel(r.source), status: STATUS_LABEL[r.status] ?? r.status, at: money(n(r.total_room_charges)) })),
        totals: rows.length ? { code: `${rows.length} booking${rows.length === 1 ? "" : "s"}`, nights: num(rows.reduce((s, r) => s + r.nights, 0)), at: money(round2(at)) } : undefined,
        emptyMessage: "No cancellations or no-shows in this period.",
      },
    ]);
  },
};

const PRODUCTION: ReportDef = {
  key: "production",
  title: "Production by source and segment",
  description: "Where bookings come from: stays, room nights and room revenue by how they were booked and by guest type.",
  group: "Sales",
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const rows = await listStays(ctx, { statuses: ["confirmed", "checked_in", "checked_out"], arrival: spanRange(p.from, p.to) });
    const totalRevenue = rows.reduce((s, r) => s + n(r.total_room_charges), 0);
    const label = await optionLabelers(ctx);
    // Grouped by the stored value, so two options with the same wording stay on separate lines.
    const group = (pick: (r: StayListRow) => { key: string; name: string }): ReportSection["rows"] => {
      const m = new Map<string, { name: string; stays: number; nights: number; revenue: number }>();
      for (const r of rows) {
        const { key: k, name } = pick(r);
        const v = m.get(k) ?? { name, stays: 0, nights: 0, revenue: 0 };
        v.stays += 1;
        v.nights += r.nights;
        v.revenue += n(r.total_room_charges);
        m.set(k, v);
      }
      return [...m.values()].sort((a, b) => b.revenue - a.revenue).map((v) => ({
        name: v.name,
        stays: num(v.stays),
        nights: num(v.nights),
        adr: money(v.nights ? round2(v.revenue / v.nights) : null),
        revenue: money(round2(v.revenue)),
        share: pct(totalRevenue > 0 ? Math.round((v.revenue / totalRevenue) * 1000) / 10 : null),
      }));
    };
    const cols = (first: string): ReportSection["columns"] => [
      { key: "name", label: first, kind: "text" },
      { key: "stays", label: "Stays", kind: "number" },
      { key: "nights", label: "Room nights", kind: "number" },
      { key: "adr", label: "Average rate", kind: "money" },
      { key: "revenue", label: "Room revenue", kind: "money" },
      { key: "share", label: "Share of revenue", kind: "percent" },
    ];
    return doc(
      PRODUCTION,
      ctx,
      `Arrivals ${rangeText(p)}`,
      [
        { title: "By source", columns: cols("Booked through"), rows: group((r) => ({ key: r.source, name: label.source(r.source) })), emptyMessage: "No bookings with arrivals in this period." },
        { title: "By segment", columns: cols("Guest type"), rows: group((r) => ({ key: r.market_segment, name: label.segment(r.market_segment) })), emptyMessage: "No bookings with arrivals in this period." },
      ],
      ["Room revenue is each booking's room charge after booking discounts, before tax, counted in the period the guest is due to arrive. Cancellations and no-shows are left out."],
    );
  },
};

/* ---------- Housekeeping ---------- */

const HOUSEKEEPING: ReportDef = {
  key: "housekeeping",
  title: "Housekeeping",
  description: "Where every room stands now, and today's cleaning figures by attendant.",
  group: "Housekeeping",
  audience: "operations",
  period: "none",
  async build(ctx) {
    const [rooms, report] = await Promise.all([
      ctx.service.schema("hotel").from("room_units").select("floor,status").eq("tenant_id", ctx.tenantId),
      getHousekeepingDailyReport(ctx.service, ctx.tenantId),
    ]);
    const STATUS: [string, string][] = [
      ["occupied", "Occupied"],
      ["vacant_clean", "Vacant and clean"],
      ["inspected", "Inspected"],
      ["ready_for_occupancy", "Ready for guests"],
      ["dirty", "Dirty"],
      ["cleaning_in_progress", "Being cleaned"],
      ["maintenance", "Maintenance"],
      ["out_of_order", "Out of order"],
    ];
    const byFloor = new Map<number, Record<string, number>>();
    for (const r of rooms.data ?? []) {
      const f = byFloor.get(r.floor as number) ?? {};
      f[r.status as string] = (f[r.status as string] ?? 0) + 1;
      byFloor.set(r.floor as number, f);
    }
    const floors = [...byFloor.entries()].sort(([a], [b]) => a - b);
    const sum = (key: string) => floors.reduce((s, [, f]) => s + (f[key] ?? 0), 0);
    return doc(
      HOUSEKEEPING,
      ctx,
      `Right now · ${formatLongDate(ctx.today)}`,
      [
        {
          title: "Room status by floor",
          columns: [{ key: "floor", label: "Floor", kind: "text" }, ...STATUS.map(([key, label]) => ({ key, label, kind: "number" as const })), { key: "all", label: "Rooms", kind: "number" as const }],
          rows: floors.map(([floor, f]) => ({ floor: floorLabelPlain(Number(floor)), ...Object.fromEntries(STATUS.map(([k]) => [k, num(f[k] ?? 0)])), all: num(Object.values(f).reduce((s, v) => s + v, 0)) })),
          totals: floors.length ? { floor: "All floors", ...Object.fromEntries(STATUS.map(([k]) => [k, num(sum(k))])), all: num(floors.reduce((s, [, f]) => s + Object.values(f).reduce((a, v) => a + v, 0), 0)) } : undefined,
          emptyMessage: "No rooms have been added yet.",
        },
        {
          title: "Today's cleaning",
          columns: [
            { key: "measure", label: "Measure", kind: "text" },
            { key: "value", label: "Today", kind: "text" },
          ],
          rows: [
            { measure: "Cleaning tasks created", value: String(report.tasksCreatedToday) },
            { measure: "Rooms made ready", value: String(report.tasksCompletedToday) },
            { measure: "Average clean time", value: report.averageCleanMinutes != null ? `${report.averageCleanMinutes} minutes` : "No cleans finished yet" },
            { measure: "Passed inspection first time", value: report.inspectionPassRate != null ? `${report.inspectionPassRate}%` : "No inspections yet" },
          ],
        },
        {
          title: "Rooms cleaned per attendant",
          columns: [
            { key: "name", label: "Attendant", kind: "text" },
            { key: "rooms", label: "Rooms cleaned", kind: "number" },
          ],
          rows: report.perAttendant.map((a) => ({ name: a.name, rooms: num(a.roomsCleaned) })),
          emptyMessage: "No rooms have been finished yet today.",
        },
      ],
    );
  },
};

/* ---------- Staff ---------- */

const STAFF_ACTIVITY: ReportDef = {
  key: "staff-activity",
  title: "Staff activity",
  description: "What each person did: actions recorded against their login, the days they were active, rooms cleaned and how long a clean took.",
  group: "Management",
  // Owners, admins and Accounts. A head of department sees their own team on My team and Activity.
  audience: "finance",
  period: "range",
  async build(ctx, params) {
    const p = clampParams(params);
    const from = hotelDayStart(p.from, ctx.timeZone);
    const to = hotelDayStart(addDays(p.to, 1), ctx.timeZone);
    type Log = { action: string; actor_user_id: string | null; actor_name: string | null; department: string | null; created_at: string };
    const logs = await fetchAll<Log>((a, b) =>
      ctx.service
        .schema("hotel")
        .from("audit_logs")
        .select("action,actor_user_id,actor_name,department,created_at")
        .eq("tenant_id", ctx.tenantId)
        .not("actor_user_id", "is", null)
        .gte("created_at", from)
        .lt("created_at", to)
        .order("created_at", { ascending: true })
        .range(a, b),
    ).catch(() =>
      // Before the activity-log migration there are no name or department columns.
      fetchAll<Log>((a, b) =>
        ctx.service
          .schema("hotel")
          .from("audit_logs")
          .select("action,actor_user_id,created_at")
          .eq("tenant_id", ctx.tenantId)
          .not("actor_user_id", "is", null)
          .gte("created_at", from)
          .lt("created_at", to)
          .order("created_at", { ascending: true })
          .range(a, b),
      ),
    );

    type Clean = { completed_by: string | null; started_at: string | null; completed_at: string | null };
    const cleans = await fetchAll<Clean>((a, b) =>
      ctx.service
        .schema("hotel")
        .from("housekeeping_tasks")
        .select("completed_by,started_at,completed_at")
        .eq("tenant_id", ctx.tenantId)
        .not("completed_by", "is", null)
        .gte("completed_at", from)
        .lt("completed_at", to)
        .range(a, b),
    ).catch(() => [] as Clean[]);

    const people = await getDepartmentLoginsForTenant(ctx.tenantId, { includeSuspended: true }).catch(() => []);
    const known = new Map(people.map((x) => [x.userId, x]));

    type Person = { id: string; name: string; department: string; actions: number; days: Set<string>; byAction: Map<string, number>; cleaned: number; minutes: number[] };
    const byPerson = new Map<string, Person>();
    const personOf = (id: string, name?: string | null, department?: string | null): Person => {
      let x = byPerson.get(id);
      if (!x) {
        const k = known.get(id);
        x = { id, name: k?.fullName ?? name ?? "Owner or admin", department: k?.departmentRole ?? department ?? "", actions: 0, days: new Set(), byAction: new Map(), cleaned: 0, minutes: [] };
        byPerson.set(id, x);
      }
      return x;
    };
    for (const l of logs) {
      if (!l.actor_user_id) continue;
      const x = personOf(l.actor_user_id, l.actor_name, l.department);
      x.actions += 1;
      x.days.add(hotelDate(l.created_at, ctx.timeZone));
      x.byAction.set(l.action, (x.byAction.get(l.action) ?? 0) + 1);
    }
    for (const c of cleans) {
      if (!c.completed_by) continue;
      const x = personOf(c.completed_by);
      x.cleaned += 1;
      if (c.started_at && c.completed_at) {
        const m = (new Date(c.completed_at).getTime() - new Date(c.started_at).getTime()) / 60_000;
        if (m >= 0 && m < 600) x.minutes.push(m);
      }
    }
    const rows = [...byPerson.values()].sort((a, b) => b.actions - a.actions);
    const pretty = (s: string) => s.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());
    return doc(STAFF_ACTIVITY, ctx, rangeText(p), [
      {
        title: "By person",
        columns: [
          { key: "name", label: "Person", kind: "text" },
          { key: "department", label: "Department", kind: "text" },
          { key: "actions", label: "Actions", kind: "number" },
          { key: "days", label: "Days active", kind: "number" },
          { key: "cleaned", label: "Rooms cleaned", kind: "number" },
          { key: "avg", label: "Average clean (minutes)", kind: "number" },
        ],
        rows: rows.map((x) => ({
          name: x.name,
          department: x.department || "—",
          actions: num(x.actions),
          days: num(x.days.size),
          cleaned: num(x.cleaned),
          avg: num(x.minutes.length ? Math.round(x.minutes.reduce((s, m) => s + m, 0) / x.minutes.length) : null),
        })),
        emptyMessage: "Nothing was recorded against a person in this period.",
      },
      {
        title: "What they did most",
        columns: [
          { key: "name", label: "Person", kind: "text" },
          { key: "top", label: "Most frequent actions", kind: "text" },
        ],
        rows: rows.map((x) => ({
          name: x.name,
          top:
            [...x.byAction.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 4)
              .map(([action, n]) => `${pretty(action)} (${n})`)
              .join(", ") || "—",
        })),
        emptyMessage: "Nothing was recorded against a person in this period.",
      },
    ], ["Actions are what the system recorded against each login. Staff who share a screen are counted separately, by the PIN they used. Work done before per-person logins were switched on shows against the shared login."]);
  },
};

const MANAGERS: ReportDef = {
  key: "managers",
  title: "Manager's daily report",
  description: "Occupancy, ADR, RevPAR and revenue by department for a day, the month and the year, against last year and budget.",
  group: "Management",
  audience: "finance",
  period: "day",
  async build(ctx, p) {
    return managersReportDocument(await getManagersReport(ctx.service, ctx.tenantId, p.date, ctx.currency));
  },
};

const FORECAST: ReportDef = {
  key: "forecast",
  title: "Forecast and booking pace",
  description: "Rooms on the books for the next 30, 60 and 90 days, pick-up, and pace against last year.",
  group: "Management",
  audience: "finance",
  period: "none",
  async build(ctx) {
    return forecastDocument(await getForecastReport(ctx.service, ctx.tenantId, ctx.currency));
  },
};

export const REPORTS: ReportDef[] = [
  MANAGERS,
  FORECAST,
  REVENUE_BY_DEPARTMENT,
  ROOM_TYPES,
  ARRIVALS,
  DEPARTURES,
  IN_HOUSE,
  HOUSEKEEPING,
  STAFF_ACTIVITY,
  GUEST_LEDGER,
  CASHIER,
  TAX,
  FB_SALES,
  ROOM_SERVICE_ORDERS,
  PRODUCTION,
  CANCELLATIONS,
];

export function getReportDef(key: string): ReportDef | null {
  return REPORTS.find((r) => r.key === key) ?? null;
}

export function reportsFor(caps: { canViewFinance: boolean; canViewOperations: boolean }): ReportDef[] {
  return REPORTS.filter((r) => (r.audience === "finance" ? caps.canViewFinance : caps.canViewOperations));
}

export async function buildReport(def: ReportDef, ctx: ReportContext, params: ReportParams): Promise<ReportDocument> {
  return def.build(ctx, params);
}
