import type { Metadata } from "next";
import Link from "next/link";
import { Banknote, CalendarDays, TrendingUp, Wallet } from "lucide-react";
import { HmsCard, HmsPageHeader, HmsStatStrip, HmsStatTile, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { eventReport, type EventGroupRow } from "@/lib/hms/events/reports";
import { daysBetween, formatDay, nairaEvent } from "@/lib/hms/events/shared";

export const metadata: Metadata = { title: "Event reports" };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const n = (v: number) => v.toLocaleString("en-NG");
const plural = (v: number, one: string) => `${n(v)} ${one}${v === 1 ? "" : "s"}`;
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-slate-600">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-sm">
        <thead><tr className="border-b border-slate-200 text-slate-600">{head.map((h, i) => <th key={h} className={`py-2 pr-3 font-medium ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-slate-100 align-top">{r.map((c, j) => <td key={j} className={`py-2 pr-3 ${j ? "text-right tabular-nums" : "text-slate-900"}`}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
const groupRows = (rows: EventGroupRow[]) => rows.map((r) => [r.label, n(r.events), n(r.guests), nairaEvent(r.income), nairaEvent(r.profit)]);

/** What events earned, what they cost, and where bookings are being lost. */
export default async function EventReportsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ from?: string; until?: string }> }) {
  const [{ slug }, q] = await Promise.all([params, searchParams]);
  return eventsShell(slug, ["events-reports"], async ({ ctx, access, can, today }) => {
    let from = q.from && DAY.test(q.from) ? q.from : `${today.slice(0, 7)}-01`;
    let until = q.until && DAY.test(q.until) ? q.until : today;
    if (from > until) [from, until] = [until, from];
    if (daysBetween(from, until) > 366) from = `${Number(until.slice(0, 4)) - 1}${until.slice(4)}`;
    const r = await eventReport(ctx, from, until, today);
    const open = can("events") || can("events-money");
    const p = r.pipeline;
    return (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} meaning="money" title="Event reports" description={`${formatDay(from)} to ${formatDay(until)}.`} />
        <form className="flex flex-wrap items-end gap-3" method="get">
          <label className="text-sm font-medium text-slate-800">From<input type="date" name="from" defaultValue={from} className={`${hmsInput} mt-1`} /></label>
          <label className="text-sm font-medium text-slate-800">To<input type="date" name="until" defaultValue={until} className={`${hmsInput} mt-1`} /></label>
          <button type="submit" className={hmsButton.secondary}>Show</button>
        </form>
        <HmsStatStrip label="Events in this period" columns={4}>
          <HmsStatTile icon={CalendarDays} label="Events" value={n(r.totals.events)} hint={plural(r.totals.guests, "guest")} meaning="guests" />
          <HmsStatTile icon={Banknote} label="Income" value={nairaEvent(r.totals.income)} hint={r.totals.cancelFees ? `Plus ${nairaEvent(r.totals.cancelFees)} in cancellation fees` : "Without VAT and the state levy"} meaning="money" />
          <HmsStatTile icon={TrendingUp} label="Profit" value={nairaEvent(r.totals.profit)} hint={`After ${nairaEvent(r.totals.cost)} in costs`} meaning="money" {...(r.totals.missing ? { status: "warning" as const, statusText: `${plural(r.totals.missing, "event")} with costs missing` } : {})} />
          <HmsStatTile icon={Wallet} label="Still owed" value={nairaEvent(r.totals.owed)} meaning="money" />
        </HmsStatStrip>

        <HmsCard id="events" meaning="money" title="Each event" description="Profit is only right when every cost has been typed.">
          <Table empty="No events in this period." head={["Event", "Income", "Costs", "Profit", "Owed"]} rows={r.events.map((e) => [
            <span key="t">{open ? <Link className="font-medium text-sky-700 underline" href={`/hms/${slug}/events/${e.id}?tab=money`}>{e.title}</Link> : <span className="font-medium">{e.title}</span>}<span className="block text-xs text-slate-600">{e.code}, {formatDay(e.day)}, {e.halls.join(", ")}</span>{e.missing.length ? <span className="block text-xs text-amber-800">Not typed: {e.missing.join(", ").toLowerCase()}</span> : null}</span>,
            nairaEvent(e.income), nairaEvent(e.cost), <span key="p">{nairaEvent(e.profit)}{e.margin != null ? <span className="block text-xs text-slate-600">{e.margin}%</span> : null}</span>, nairaEvent(e.owed),
          ])} />
        </HmsCard>
        <HmsCard id="halls" meaning="rooms" title="Halls">
          <Table empty="No halls yet." head={["Hall", "Events", "Days used", "Income", "Profit"]} rows={r.byHall.map((h) => [h.label, n(h.events), `${n(h.daysUsed)} of ${n(h.daysInPeriod)}`, nairaEvent(h.income), nairaEvent(h.profit)])} />
        </HmsCard>
        <div className="grid gap-6 xl:grid-cols-2">
          <HmsCard id="days" meaning="guests" title="Days of the week"><Table empty="No events in this period." head={["Day", "Events", "Guests", "Income", "Profit"]} rows={groupRows(r.byDay)} /></HmsCard>
          <HmsCard id="types" meaning="guests" title="Types of event"><Table empty="No events in this period." head={["Type", "Events", "Guests", "Income", "Profit"]} rows={groupRows(r.byType)} /></HmsCard>
          <HmsCard id="won" meaning="attention" title="Bookings won and lost" description="Counts bookings first made in this period.">
            <dl className="grid grid-cols-3 gap-3 text-sm">{([["Made", p.made], ["Quoted", p.quoted], ["Won", p.won], ["Lost", p.lost], ["Cancelled", p.cancelled], ["Still open", p.open]] as const).map(([k, v]) => <div key={k}><dt className="text-slate-600">{k}</dt><dd className="text-lg font-semibold tabular-nums">{n(v)}</dd></div>)}</dl>
            {p.wonPercent != null ? <p className="mt-3 text-sm text-slate-800">{p.wonPercent}% of the bookings that were decided were won.</p> : null}
            {p.lostReasons.length ? <><h3 className="mt-3 text-sm font-semibold">Why they did not book</h3><ul className="text-sm">{p.lostReasons.map((x) => <li key={x.reason} className="flex justify-between py-1"><span>{x.reason}</span><span className="tabular-nums">{n(x.count)}</span></li>)}</ul></> : null}
          </HmsCard>
          <HmsCard id="expected" meaning="money" title="Money still to come" description="From today on. Dates only on hold may not happen.">
            <Table empty="No coming events." head={["Month", "Events", "Confirmed", "On hold"]} rows={r.expected.map((x) => [monthName(x.month), n(x.events), nairaEvent(x.confirmed), nairaEvent(x.held)])} />
          </HmsCard>
        </div>
        <HmsCard id="empty" meaning="attention" title="Empty weekends ahead" description="Good dates to offer to customers who are still deciding.">
          {r.emptyWeekends.length ? <ul className="space-y-3 text-sm">{r.emptyWeekends.map((h) => <li key={h.hall}><p className="font-medium text-slate-900">{h.hall}: {n(h.free)} of {plural(h.outOf, "day")} free</p>{h.days.length ? <p className="text-slate-700">{h.days.map(formatDay).join(" · ")}</p> : null}</li>)}</ul> : <p className="text-sm text-slate-600">No halls yet.</p>}
        </HmsCard>
      </>
    );
  });
}
