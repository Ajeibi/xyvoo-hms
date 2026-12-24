"use client";

import { HmsAlert, HmsCard, HmsPill, HmsWarning, hmsButton } from "@/components/hms/hms-ui";
import type { EventSheet } from "@/lib/hms/events/work";
import { EVENT_DEPARTMENT_LABEL, LAYOUT_LABEL, eventTypeLabel, formatMoment, formatWhen, isLiveStage, type EventDepartment } from "@/lib/hms/events/shared";
import { Check, StagePill, useEventAction } from "./kit";

/** One event sheet as a department sees it: what to prepare and by when. It never shows a price. */
export function SheetClient({ slug, sheet, departments, timeZone }: { slug: string; sheet: EventSheet; departments: EventDepartment[]; timeZone: string }) {
  const action = useEventAction("/api/hotel/events/sheet", slug);
  const seenBy = (d: string) => sheet.seen.filter((s) => s.department === d).sort((a, b) => b.version - a.version)[0];
  const mine = departments.filter((d) => (sheet.needsSeen[d] ?? 0) > (seenBy(d)?.version ?? 0));
  const from = Math.min(...mine.map((d) => seenBy(d)?.version ?? 0));
  const fresh = sheet.changes.filter((c) => c.version > from && c.departments.some((d) => mine.includes(d as EventDepartment)));
  const live = isLiveStage(sheet.stage);
  return (
    <div className="space-y-6">
      {sheet.stage === "cancelled" ? <HmsWarning title="This event is cancelled">Stop all preparations.</HmsWarning> : null}
      {mine.length ? (
        <HmsCard id="changed" meaning="attention" title="New for you" actions={<button type="button" className={hmsButton.primary} disabled={action.busy} onClick={() => void action.send({ action: "seen", eventId: sheet.id })}>I have seen this</button>}>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-900">{fresh.map((c, i) => <li key={i}>{c.detail} <span className="text-slate-600">{formatMoment(c.at, timeZone)}</span></li>)}</ul>
        </HmsCard>
      ) : null}
      <HmsAlert message={action.error} />
      <HmsCard id="sheet" meaning="guests" title={sheet.title} description={`${sheet.code} · ${eventTypeLabel(sheet.eventType)} · version ${sheet.version}`} actions={<div className="flex items-center gap-2"><StagePill stage={sheet.stage} /><a className={hmsButton.small} href={`/hms-print/${slug}/event/${sheet.id}?doc=sheet`} target="_blank" rel="noreferrer">Print</a></div>}>
        <p className="text-sm text-slate-900"><strong className="text-lg">{(sheet.guestsActual ?? sheet.guests).toLocaleString("en-NG")} guests</strong>{sheet.guestsAreFinal ? " (final number)" : " (may still change)"}{sheet.ownerName ? `. Ask ${sheet.ownerName} about anything unclear.` : ""}</p>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {sheet.sessions.map((s) => <li key={s.id} className="py-2"><p className="font-medium text-slate-900">{s.hallName}{s.title ? `, ${s.title}` : ""}</p><p className="text-slate-700">{formatWhen(s.startsAt, s.endsAt, timeZone)}, {LAYOUT_LABEL[s.layout].toLowerCase()}. Start setting up {s.setupMinutes} minutes before; clear within {s.cleanupMinutes} minutes after.</p></li>)}
        </ul>
        {sheet.notes ? <p className="mt-3 whitespace-pre-line text-sm text-slate-800">{sheet.notes}</p> : null}
      </HmsCard>
      <HmsCard id="tasks" meaning="team" title="Your tasks">
        {sheet.tasks.length ? (
          <ul className="divide-y divide-slate-100">
            {sheet.tasks.map((t) => (
              <li key={t.id} className="py-3">
                <Check checked={Boolean(t.doneAt)} disabled={action.busy || !live} onChange={(done) => void action.send({ action: "task", eventId: sheet.id, taskId: t.id, done })}><span className={t.doneAt ? "text-slate-500 line-through" : "text-slate-900"}>{t.title}</span></Check>
                <p className="pl-6 text-xs text-slate-600">{EVENT_DEPARTMENT_LABEL[t.department as EventDepartment] ?? t.department}{t.doneAt ? `, done by ${t.doneByName ?? "staff"}` : t.dueAt ? `, by ${formatMoment(t.dueAt, timeZone)}` : ""}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">No tasks for your department.</p>}
      </HmsCard>
      <div className="grid gap-6 lg:grid-cols-2">
        <HmsCard id="menu" meaning="food" title="Menu">
          {sheet.menu.length ? <ul className="divide-y divide-slate-100 text-sm">{sheet.menu.map((m) => <li key={m.id} className="flex justify-between gap-3 py-2"><span>{m.serveAt ? <strong>{m.serveAt} </strong> : null}{m.name}{m.notes ? <span className="block text-xs text-slate-600">{m.notes}</span> : null}</span><span className="whitespace-nowrap tabular-nums">{m.portions.toLocaleString("en-NG")} portions</span></li>)}</ul> : <p className="text-sm text-slate-600">No food for this event.</p>}
          {sheet.dietaryNotes ? <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-950"><strong>Dietary notes:</strong> {sheet.dietaryNotes}</p> : null}
        </HmsCard>
        <HmsCard id="items" meaning="stock" title="What to bring out">
          {sheet.items.length ? <ul className="divide-y divide-slate-100 text-sm">{sheet.items.map((x, i) => <li key={i} className="flex justify-between gap-3 py-2"><span>{x.description}{x.addedOnDay ? <> <HmsPill tone="amber">Added on the day</HmsPill></> : null}</span><span className="tabular-nums">{x.quantity.toLocaleString("en-NG")} {x.unit}</span></li>)}</ul> : <p className="text-sm text-slate-600">Nothing extra.</p>}
        </HmsCard>
      </div>
      {sheet.contacts.length || sheet.vendors.length ? (
        <HmsCard id="people" meaning="team" title="People and vendors">
          <ul className="space-y-1 text-sm">{[...sheet.contacts.map((c) => ({ name: c.name, note: c.role, phone: c.phone })), ...sheet.vendors.map((v) => ({ name: v.name, note: v.service, phone: v.phone }))].map((p, i) => <li key={i}>{p.name}{p.note ? `, ${p.note}` : ""}{p.phone ? <>, <a className="text-sky-700 underline" href={`tel:${p.phone}`}>{p.phone}</a></> : null}</li>)}</ul>
        </HmsCard>
      ) : null}
      <HmsCard id="seen" meaning="neutral" title="Who has seen it">
        <ul className="flex flex-wrap gap-2 text-sm">{(Object.keys(sheet.needsSeen) as EventDepartment[]).map((d) => { const s = seenBy(d); const ok = (s?.version ?? 0) >= (sheet.needsSeen[d] ?? 0); return <li key={d}><HmsPill tone={ok ? "green" : "amber"}>{EVENT_DEPARTMENT_LABEL[d]}: {ok ? `seen${s?.byName ? ` by ${s.byName}` : ""}` : "not yet"}</HmsPill></li>; })}</ul>
      </HmsCard>
    </div>
  );
}
