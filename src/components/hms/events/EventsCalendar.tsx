import Link from "next/link";
import { ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { EVENT_STAGE_LABEL, EVENT_STAGES, addDays, nairaEvent, type EventStage } from "@/lib/hms/events/shared";

/* The events calendar and list. Display only: moving around is by links, so each view has its own address. */

export type CalendarView = "month" | "week" | "day" | "list";
export type CalendarSlot = { eventId: string; code: string; title: string; hallId: string; hallName: string; state: "held" | "confirmed"; from: string; until: string; time: string; busy: string };
export type CalendarEvent = { id: string; code: string; title: string; customer: string; type: string; stage: EventStage; held: string | null; waiting: boolean; when: string; halls: string; guests: number; total: number; owed: number; late: number };

const dayName = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
const SLOT = { held: "border-dashed border-amber-500 bg-amber-50 text-amber-950", confirmed: "border-emerald-600 bg-emerald-50 text-emerald-950" };

export function rangeFor(view: CalendarView, date: string): { from: string; until: string } {
  if (view === "day") return { from: date, until: addDays(date, 1) };
  const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (view === "week") return { from: monday(date), until: addDays(monday(date), 7) };
  const from = monday(`${date.slice(0, 7)}-01`);
  return { from, until: addDays(from, 42) };
}
function step(view: CalendarView, date: string, by: 1 | -1) {
  if (view === "day") return addDays(date, by);
  if (view === "week") return addDays(date, 7 * by);
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1 + by, 1)).toISOString().slice(0, 10);
}

function Slot({ slug, s, hall = true }: { slug: string; s: CalendarSlot; hall?: boolean }) {
  return (
    <Link href={`/hms/${slug}/events/${s.eventId}`} title={`In use with setup and clean-up: ${s.busy}`} className={`block rounded-lg border-l-4 px-2 py-1 text-xs leading-5 hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${SLOT[s.state]}`}>
      <span className="block truncate font-semibold">{s.title}</span>
      <span className="block truncate">{hall ? `${s.hallName}, ` : ""}{s.time}</span>
      <span className="sr-only">{s.state === "held" ? "On hold" : "Confirmed"}</span>
    </Link>
  );
}
const onDay = (slots: CalendarSlot[], day: string) => slots.filter((s) => s.from <= day && s.until >= day);

export function EventsCalendar({ slug, view, date, today, hallId, halls, slots }: { slug: string; view: Exclude<CalendarView, "list">; date: string; today: string; hallId: string; halls: { id: string; name: string }[]; slots: CalendarSlot[] }) {
  const base = `/hms/${slug}/events`;
  const link = (v: CalendarView, d: string) => `${base}?view=${v}&date=${d}${hallId ? `&hall=${hallId}` : ""}`;
  const { from } = rangeFor(view, date);
  const days = Array.from({ length: view === "day" ? 1 : view === "week" ? 7 : 42 }, (_, i) => addDays(from, i));
  const title = view === "month" ? dayName(date, { month: "long", year: "numeric" }) : view === "day" ? dayName(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : `${dayName(days[0]!, { day: "numeric", month: "short" })} to ${dayName(days[6]!, { day: "numeric", month: "short", year: "numeric" })}`;
  const shown = halls.filter((h) => !hallId || h.id === hallId);
  const freeDay = (d: string) => `${base}/new?date=${d}${hallId ? `&hall=${hallId}` : ""}`;

  return (
    <section aria-label="Calendar" className="rounded-2xl border border-slate-200/80 bg-white p-3 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Link href={link(view, step(view, date, -1))} className={hmsButton.small} aria-label="Earlier"><ChevronLeft className="h-4 w-4" aria-hidden /></Link>
          <Link href={link(view, today)} className={hmsButton.small}>Today</Link>
          <Link href={link(view, step(view, date, 1))} className={hmsButton.small} aria-label="Later"><ChevronRight className="h-4 w-4" aria-hidden /></Link>
          <h2 className="ml-2 font-heading text-lg font-semibold text-slate-900">{title}</h2>
        </div>
        <form className="flex items-end gap-2" action={base}>
          <input type="hidden" name="view" value={view} />
          <input type="date" name="date" defaultValue={date} aria-label="Go to date" className={`${hmsInput} !w-auto !px-3 !py-2`} />
          <select name="hall" defaultValue={hallId} aria-label="Hall" className={`${hmsInput} !w-auto !px-3 !py-2`}>
            <option value="">All halls</option>
            {halls.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
          <button className={hmsButton.small}>Show</button>
        </form>
      </div>

      {view === "month" ? (
        <>
          <div className="hidden grid-cols-7 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 md:grid">
            {days.slice(0, 7).map((d) => <div key={d} className="bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-600">{dayName(d, { weekday: "short" })}</div>)}
            {days.map((d) => {
              const list = onDay(slots, d);
              const inMonth = d.slice(0, 7) === date.slice(0, 7);
              return (
                <div key={d} className={`min-h-28 min-w-0 space-y-1 p-1.5 ${inMonth ? "bg-white" : "bg-slate-50"}`}>
                  <Link href={link("day", d)} aria-label={dayName(d, { weekday: "long", day: "numeric", month: "long" })} className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-xs font-semibold ${d === today ? "bg-xyvoo-blue-deep text-white" : inMonth ? "text-slate-900 hover:bg-slate-100" : "text-slate-500 hover:bg-slate-100"}`}>{Number(d.slice(8))}</Link>
                  {list.slice(0, 3).map((s, i) => <Slot key={i} slug={slug} s={s} />)}
                  {list.length > 3 ? <Link href={link("day", d)} className="block px-1 text-xs font-medium text-blue-700">{list.length - 3} more</Link> : null}
                </div>
              );
            })}
          </div>
          <ul className="divide-y divide-slate-100 md:hidden">
            {days.filter((d) => d.slice(0, 7) === date.slice(0, 7) && onDay(slots, d).length).map((d) => (
              <li key={d} className="grid grid-cols-[4rem_1fr] gap-2 py-2">
                <Link href={link("day", d)} className="text-sm font-semibold text-slate-900">{dayName(d, { weekday: "short", day: "numeric" })}</Link>
                <div className="space-y-1">{onDay(slots, d).map((s, i) => <Slot key={i} slug={slug} s={s} />)}</div>
              </li>
            ))}
            {slots.some((s) => s.from.slice(0, 7) <= date.slice(0, 7) && s.until.slice(0, 7) >= date.slice(0, 7)) ? null : <li className="py-6 text-center text-sm text-slate-600">Nothing booked this month.</li>}
          </ul>
        </>
      ) : view === "week" ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] table-fixed border-separate border-spacing-1 text-sm">
            <thead>
              <tr>
                <th scope="col" className="w-32 text-left text-xs font-semibold text-slate-600">Hall</th>
                {days.map((d) => <th key={d} scope="col" className={`rounded-lg py-1 text-xs font-semibold ${d === today ? "bg-blue-50 text-blue-900" : "text-slate-600"}`}><Link href={link("day", d)}>{dayName(d, { weekday: "short", day: "numeric", month: "short" })}</Link></th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((h) => (
                <tr key={h.id}>
                  <th scope="row" className="py-2 pr-2 text-left align-top font-medium text-slate-900">{h.name}</th>
                  {days.map((d) => {
                    const list = onDay(slots.filter((s) => s.hallId === h.id), d);
                    return (
                      <td key={d} className="h-16 rounded-lg bg-slate-50 p-1 align-top">
                        <div className="space-y-1">
                          {list.map((s, i) => <Slot key={i} slug={slug} s={s} hall={false} />)}
                          {list.length || d < today ? null : <Link href={`${base}/new?date=${d}&hall=${h.id}`} className="block rounded-lg px-2 py-1 text-xs text-slate-600 hover:bg-white hover:text-blue-700">Free<span className="sr-only">: book {h.name} on {dayName(d, { day: "numeric", month: "long" })}</span></Link>}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {shown.map((h) => {
            const list = onDay(slots.filter((s) => s.hallId === h.id), date);
            return (
              <li key={h.id} className="grid gap-2 py-3 sm:grid-cols-[12rem_1fr]">
                <p className="font-medium text-slate-900">{h.name}</p>
                <div className="space-y-2">
                  {list.map((s, i) => (
                    <div key={i}>
                      <Slot slug={slug} s={s} hall={false} />
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-600"><Clock className="h-3 w-3" aria-hidden />In use with setup and clean-up: {s.busy}</p>
                    </div>
                  ))}
                  {list.length ? null : <p className="text-sm text-slate-600">Free all day</p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex flex-wrap gap-4 text-xs text-slate-600">
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-3 rounded border-l-4 border-emerald-600 bg-emerald-50" />Confirmed</span>
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-3 rounded border-l-4 border-dashed border-amber-500 bg-amber-50" />On hold, not paid yet</span>
        </p>
        {view === "day" && date >= today ? <Link href={freeDay(date)} className={hmsButton.secondary}>New booking for this day</Link> : null}
      </div>
    </section>
  );
}

export function EventsList({ slug, events, q, stage, waiting }: { slug: string; events: CalendarEvent[]; q: string; stage: string; waiting: boolean }) {
  return (
    <section aria-label="Bookings" className="rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <form action={`/hms/${slug}/events`} className="flex flex-wrap items-end gap-2 border-b border-slate-100 p-3 sm:p-5">
        <input type="hidden" name="view" value="list" />
        <div className="min-w-48 flex-1"><label htmlFor="ev-q" className="mb-1 block text-sm font-medium text-slate-800">Search</label><input id="ev-q" name="q" type="search" defaultValue={q} placeholder="Name, phone or EV number" className={hmsInput} /></div>
        <div><label htmlFor="ev-stage" className="mb-1 block text-sm font-medium text-slate-800">Show</label>
          <select id="ev-stage" name="stage" defaultValue={waiting ? "waiting" : stage} className={hmsInput}>
            <option value="open">All current bookings</option>
            <option value="waiting">Waiting for a date</option>
            {EVENT_STAGES.map((s) => <option key={s} value={s}>{EVENT_STAGE_LABEL[s]}</option>)}
          </select>
        </div>
        <button className={hmsButton.secondary}>Show</button>
      </form>
      {events.length ? (
        <ul className="divide-y divide-slate-100">
          {events.map((e) => (
            <li key={e.id}>
              <Link href={`/hms/${slug}/events/${e.id}`} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 sm:px-5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">{e.title}<HmsPill tone={e.stage === "confirmed" || e.stage === "in_progress" ? "green" : e.stage === "finished" ? "amber" : e.stage === "cancelled" ? "red" : e.stage === "quoted" ? "blue" : "slate"}>{EVENT_STAGE_LABEL[e.stage]}</HmsPill>{e.held ? <HmsPill tone="amber">Held until {e.held}</HmsPill> : null}{e.waiting ? <HmsPill tone="blue">Waiting for the date</HmsPill> : null}</p>
                  <p className="text-sm text-slate-600">{e.code} · {e.customer} · {e.type} · {e.guests.toLocaleString("en-NG")} guests</p>
                  <p className="text-sm text-slate-600">{[e.when, e.halls].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="text-right text-sm">
                  <p className="font-semibold tabular-nums text-slate-900">{nairaEvent(e.total)}</p>
                  {e.late > 0 ? <p className="font-medium text-red-700">{nairaEvent(e.late)} late</p> : e.owed > 0 ? <p className="text-slate-600">{nairaEvent(e.owed)} to pay</p> : e.total > 0 ? <p className="text-emerald-800">Paid</p> : null}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-10 text-center text-sm text-slate-600">No bookings match.</p>
      )}
    </section>
  );
}
