import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, CircleDollarSign, Hourglass, ListChecks, Plus } from "lucide-react";
import { HmsEmptyState, HmsPageHeader, HmsStatStrip, HmsStatTile, hmsButton } from "@/components/hms/hms-ui";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { EventsCalendar, EventsList, rangeFor, type CalendarEvent, type CalendarSlot, type CalendarView } from "@/components/hms/events/EventsCalendar";
import { eventMoney, loadEvents, type EventFilter } from "@/lib/hms/events/load";
import { eventsAtAGlance } from "@/lib/hms/events/reports";
import { EVENT_STAGES, addDays, eventTypeLabel, formatMoment, formatWhen, isLiveStage, localParts, localToIso, nairaEvent, type EventStage } from "@/lib/hms/events/shared";
import { loadHalls } from "@/lib/hms/events/spaces";
import { releaseExpired } from "@/lib/hms/events/sweep";

export const metadata: Metadata = { title: "Halls and events" };

const VIEWS: { key: CalendarView; label: string }[] = [{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "day", label: "Day" }, { key: "list", label: "List" }];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function EventsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  return eventsShell(slug, ["events"], async ({ ctx, access, can, today }) => {
    const view = VIEWS.find((v) => v.key === one(query.view))?.key ?? "month";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(one(query.date)) && !Number.isNaN(Date.parse(one(query.date))) ? one(query.date) : today;
    const tz = ctx.timeZone;
    // Holds that ran out are freed first, so the calendar never shows a date as taken when it isn't.
    await releaseExpired(ctx);
    const halls = await loadHalls(ctx.db, ctx.tenantId);
    const wanted = one(query.stage);
    const range = rangeFor(view, date);
    const waiting = wanted === "waiting";
    const filter: EventFilter =
      view === "list"
        ? { search: one(query.q).trim() || undefined, limit: 200, ...(waiting ? { waiting: true } : { stages: EVENT_STAGES.includes(wanted as EventStage) ? [wanted as EventStage] : one(query.q).trim() ? undefined : ["enquiry", "quoted", "confirmed", "in_progress", "finished"] }) }
        : { from: localToIso(addDays(range.from, -1), "00:00", tz), until: localToIso(addDays(range.until, 1), "00:00", tz), stages: ["enquiry", "quoted", "confirmed", "in_progress", "finished", "closed"] };
    const [events, glance] = await Promise.all([loadEvents(ctx.db, ctx.tenantId, filter), eventsAtAGlance(ctx, today)]);
    const hall = halls.find((h) => h.id === one(query.hall))?.id ?? "";

    const slots: CalendarSlot[] = [];
    if (view !== "list")
      for (const e of events) {
        const taken = isLiveStage(e.stage) || e.stage === "closed";
        if (!taken && !e.holdExpiresAt) continue;
        for (const s of e.sessions) {
          if (hall && s.spaceId !== hall) continue;
          const a = localParts(s.startsAt, tz);
          const b = localParts(new Date(Date.parse(s.endsAt) - 60_000), tz);
          const shift = (iso: string, minutes: number) => { const p = localParts(new Date(Date.parse(iso) + minutes * 60_000), tz); return p.date === a.date ? p.time : `${p.time} on ${p.date.slice(8)}/${p.date.slice(5, 7)}`; };
          slots.push({ eventId: e.id, code: e.code, title: e.title, hallId: s.spaceId, hallName: s.hallName, state: taken ? "confirmed" : "held", from: a.date, until: b.date, time: `${a.time} to ${localParts(s.endsAt, tz).time}`, busy: `${shift(s.startsAt, -s.setupMinutes)} to ${shift(s.endsAt, s.cleanupMinutes)}` });
        }
      }
    slots.sort((a, b) => a.from.localeCompare(b.from) || a.time.localeCompare(b.time));
    const list: CalendarEvent[] =
      view === "list"
        ? events.map((e) => {
            const m = eventMoney(e, today);
            return {
              id: e.id, code: e.code, title: e.title, customer: e.customerName, type: eventTypeLabel(e.eventType), stage: e.stage, waiting: Boolean(e.waitingSince),
              held: e.holdExpiresAt && !isLiveStage(e.stage) ? formatMoment(e.holdExpiresAt, tz) : null,
              when: e.startsAt && e.endsAt ? formatWhen(e.startsAt, e.endsAt, tz) : "No date yet", halls: [...new Set(e.sessions.map((s) => s.hallName))].join(", "),
              guests: m.guests, total: m.total, owed: m.owed, late: isLiveStage(e.stage) ? m.stages.filter((s) => s.state === "late").reduce((n, s) => n + s.left, 0) : 0,
            };
          })
        : [];
    const setup = can("events-settings");
    return (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} meaning="guests" title="Halls and events" description="Every hall and every date, what is on hold and what is confirmed."
          actions={<>{setup ? <Link href={`/hms/${slug}/events/setup`} className={hmsButton.secondary}>Halls and prices</Link> : null}{halls.length ? <Link href={`/hms/${slug}/events/new${view === "day" && date >= today ? `?date=${date}` : ""}`} className={hmsButton.primary}><Plus className="h-4 w-4" aria-hidden />New booking</Link> : null}</>} />
        {halls.length ? (
          <>
            <HmsStatStrip label="At a glance" columns={4}>
              <HmsStatTile label="Events today" value={glance.today} hint={`${glance.next7} more in the next 7 days`} icon={CalendarDays} meaning="guests" href={`/hms/${slug}/events?view=day&date=${today}`} />
              <HmsStatTile label="Dates on hold" value={glance.holds} hint="Waiting for a deposit" icon={Hourglass} meaning="attention" />
              <HmsStatTile label="Late payments" value={nairaEvent(glance.lateAmount)} hint="Nothing is late" icon={CircleDollarSign} meaning="money" status={glance.late ? "critical" : undefined} statusText={`${glance.late} ${glance.late === 1 ? "event" : "events"} behind on payment`} />
              <HmsStatTile label="Finished, not closed" value={glance.toClose} hint="All closed" icon={ListChecks} meaning="care" href={`/hms/${slug}/events?view=list&stage=finished`} status={glance.toClose ? "warning" : undefined} statusText="Check the hall and close the bill" />
            </HmsStatStrip>
            <nav aria-label="Calendar view" className="flex flex-wrap gap-2">
              {VIEWS.map((v) => <Link key={v.key} href={`/hms/${slug}/events?view=${v.key}&date=${date}${hall ? `&hall=${hall}` : ""}`} aria-current={view === v.key ? "page" : undefined} className={`min-h-10 rounded-full border px-4 py-2 text-sm font-medium ${view === v.key ? "border-xyvoo-blue-deep bg-xyvoo-blue-deep text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}`}>{v.label}</Link>)}
            </nav>
            {view === "list" ? <EventsList slug={slug} events={list} q={one(query.q)} stage={wanted || "open"} waiting={waiting} /> : <EventsCalendar slug={slug} view={view} date={date} today={today} hallId={hall} halls={halls.map((h) => ({ id: h.id, name: h.name }))} slots={slots} />}
          </>
        ) : (
          <HmsEmptyState icon={CalendarDays} meaning="rooms" title="Add your halls first" description="Once a hall has a price, you can hold dates, send quotes and take bookings." action={setup ? <Link href={`/hms/${slug}/events/setup`} className={hmsButton.primary}>Add a hall</Link> : undefined} />
        )}
      </>
    );
  });
}
