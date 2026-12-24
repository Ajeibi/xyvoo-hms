import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { HmsCard, HmsEmptyState, HmsPageHeader, HmsPill, hmsButton } from "@/components/hms/hms-ui";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { SheetClient } from "@/components/hms/events/SheetClient";
import { StagePill } from "@/components/hms/events/kit";
import { getEvent } from "@/lib/hms/events/bookings";
import { eventMoney, loadEvents } from "@/lib/hms/events/load";
import { formatWhen, nairaEvent } from "@/lib/hms/events/shared";
import { eventDepartmentsFor, sheetList, toSheet } from "@/lib/hms/events/work";

export const metadata: Metadata = { title: "Event sheets" };

/** What each department has to prepare, and for the people who take money, which events still owe. */
export default async function EventWorkPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ event?: string }> }) {
  const [{ slug }, q] = await Promise.all([params, searchParams]);
  return eventsShell(slug, ["events-sheet", "events", "events-money"], async ({ ctx, auth, access, can, today }) => {
    const departments = eventDepartmentsFor({ role: auth.role, departmentRoles: auth.departmentRoles });
    const base = `/hms/${slug}/events`;
    const canOpen = can("events") || can("events-money");
    if (typeof q.event === "string" && q.event) {
      const sheet = toSheet(await getEvent(ctx, q.event), departments);
      return (
        <>
          <HmsPageHeader eyebrow={access.roleLabel} meaning="guests" title="Event sheet" description="Everything your department needs to get ready." actions={<><Link className={hmsButton.secondary} href={`${base}/work`}>All sheets</Link>{canOpen ? <Link className={hmsButton.secondary} href={`${base}/${sheet.id}`}>Open the booking</Link> : null}</>} />
          <SheetClient slug={slug} sheet={sheet} departments={departments} timeZone={ctx.timeZone} />
        </>
      );
    }
    const [sheets, owing] = await Promise.all([
      sheetList(ctx, departments),
      can("events-money") ? loadEvents(ctx.db, ctx.tenantId, { stages: ["enquiry", "quoted", "confirmed", "in_progress", "finished"] }) : [],
    ]);
    const toPay = owing.map((e) => ({ e, m: eventMoney(e, today) })).filter((x) => x.m.owed > 0 && x.e.startsAt).sort((a, b) => a.e.startsAt!.localeCompare(b.e.startsAt!));
    return (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} meaning="guests" title="Event sheets" description="Confirmed events, soonest first. Open one to see what to prepare." />
        <HmsCard id="sheets" meaning="guests" title="Coming up">
          {sheets.length ? (
            <ul className="divide-y divide-slate-100">
              {sheets.map((s) => (
                <li key={s.id}>
                  <Link href={`${base}/work?event=${s.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded-lg py-3 hover:bg-slate-50">
                    <span className="text-sm"><span className="block font-medium text-slate-900">{s.title}</span><span className="text-slate-600">{s.startsAt && s.endsAt ? formatWhen(s.startsAt, s.endsAt, ctx.timeZone) : ""}, {s.halls.join(", ")}, {s.guests.toLocaleString("en-NG")} guests</span></span>
                    <span className="flex flex-wrap items-center gap-2">
                      {s.unseen.length ? <HmsPill tone="amber">New changes</HmsPill> : null}
                      {s.tasksLate ? <HmsPill tone="red">{s.tasksLate} late</HmsPill> : s.tasksLeft ? <HmsPill tone="slate">{s.tasksLeft} to do</HmsPill> : <HmsPill tone="green">Ready</HmsPill>}
                      <StagePill stage={s.stage} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <HmsEmptyState bare icon={CalendarDays} meaning="guests" title="No confirmed events" description="The sheet appears here as soon as an event is confirmed." />}
        </HmsCard>
        {can("events-money") ? (
          <HmsCard id="owing" meaning="money" title="Still to pay" description="Open an event to record a payment. You need your own open shift.">
            {toPay.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {toPay.map(({ e, m }) => {
                  const next = m.stages.find((s) => s.left > 0);
                  return <li key={e.id}><Link href={`${base}/${e.id}?tab=money`} className="flex flex-wrap items-center justify-between gap-3 rounded-lg py-3 hover:bg-slate-50"><span><span className="block font-medium text-slate-900">{e.title}, {e.customerName}</span><span className="text-slate-600">{e.code}, {formatWhen(e.startsAt!, e.endsAt!, ctx.timeZone)}</span></span><span className="flex items-center gap-2 tabular-nums">{next?.state === "late" ? <HmsPill tone="red">Late</HmsPill> : null}{nairaEvent(m.owed)}{next ? <span className="text-slate-600">({next.label}: {nairaEvent(next.left)})</span> : null}</span></Link></li>;
                })}
              </ul>
            ) : <p className="text-sm text-slate-600">Nobody owes for an event.</p>}
          </HmsCard>
        ) : null}
      </>
    );
  });
}
