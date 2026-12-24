"use client";

import { useState } from "react";
import { toastSuccess } from "@/lib/app-toast";
import { HmsAlert, HmsCard, HmsPageHeader, HmsPill, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { HmsFilterChips } from "@/components/hms/hms-ui-client";
import type { EventView } from "@/lib/hms/events/view";
import { EVENT_TYPES, EVENT_TYPE_LABEL, LAYOUT_LABEL, LOST_REASONS, canChangeBill, eventTypeLabel, formatDay, formatMoment, formatWhen, isLiveStage, isOpenStage, nairaEvent } from "@/lib/hms/events/shared";
import { EventBill } from "./EventBill";
import { EventMoneyPanel } from "./EventMoney";
import { EventPlanPanel, EventRoomsCard } from "./EventPlan";
import { SessionsEditor, rowsFrom, rowsReady, toSessions, type SessionCheck, type SessionRow } from "./SessionsEditor";
import { Check, EventDialog, Field, NumberInput, StagePill, num, show, useEventAction } from "./kit";

type Tab = "booking" | "bill" | "money" | "plan" | "history";
type Open = null | "details" | "sessions" | "guests" | "extend" | "lost" | "confirm" | "finish" | "follow";
type Props = { slug: string; view: EventView };

/** One booking from first call to closed bill. The next thing to do is always at the top. */
export function EventClient({ slug, view, tab: asked, role }: Props & { tab: string; role: string }) {
  const { event: e, money: m, can, timeZone } = view;
  const tabs = [
    ...(can.edit ? [{ value: "booking" as const, label: "Booking" }, { value: "bill" as const, label: "Bill and quote" }] : []),
    { value: "money" as const, label: "Payments" },
    ...(can.edit ? [{ value: "plan" as const, label: "Getting ready" }, { value: "history" as const, label: "History" }] : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs.some((t) => t.value === asked) ? (asked as Tab) : tabs[0]!.value);
  const [open, setOpen] = useState<Open>(null);
  const halls = [...new Set(e.sessions.map((s) => s.hallName))].join(", ");
  return (
    <>
      <HmsPageHeader
        eyebrow={role}
        meaning="guests"
        title={e.title}
        description={[e.code, eventTypeLabel(e.eventType), halls, e.startsAt && e.endsAt ? formatWhen(e.startsAt, e.endsAt, timeZone) : "No date yet", `${m.guests.toLocaleString("en-NG")} guests`].filter(Boolean).join(" · ")}
        actions={<StagePill stage={e.stage} />}
      />
      <NextStep slug={slug} view={view} open={setOpen} go={setTab} />
      <HmsFilterChips label="Parts of this booking" options={tabs} value={tab} onChange={(v) => setTab(v as Tab)} meaning="guests" />
      <div className="space-y-6">
        {tab === "booking" ? <Booking slug={slug} view={view} open={setOpen} /> : null}
        {tab === "bill" ? <EventBill slug={slug} view={view} /> : null}
        {tab === "money" ? <EventMoneyPanel slug={slug} view={view} /> : null}
        {tab === "plan" ? <EventPlanPanel slug={slug} view={view} /> : null}
        {tab === "history" ? <History view={view} /> : null}
      </div>
      {open ? <BookingDialog key={open} slug={slug} view={view} open={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** What stands between this booking and its next stage, with the button that does it. */
function NextStep({ slug, view, open, go }: Props & { open: (o: Open) => void; go: (t: Tab) => void }) {
  const { event: e, money: m, can, timeZone } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  if (!can.edit) return null;
  const first = m.stages[0];
  const depositPaid = m.totals.total > 0 && first !== undefined && first.left <= 0;
  const holding = isOpenStage(e.stage) && view.hasHall && e.holdExpiresAt;
  const late = isLiveStage(e.stage) ? m.stages.filter((s) => s.state === "late") : [];
  const button = (label: string, onClick: () => void, main = false) => <button key={label} type="button" className={main ? hmsButton.primary : hmsButton.secondary} disabled={action.busy} onClick={onClick}>{label}</button>;
  const send = (name: string, body: object = {}) => () => void action.send({ action: name, ...body });

  let text = "";
  const buttons: React.ReactNode[] = [];
  if (isOpenStage(e.stage)) {
    text = !e.sessions.length ? "Pick the hall and date, then make a quote."
      : holding ? `The date is held until ${formatMoment(e.holdExpiresAt!, timeZone)}.${depositPaid ? " The deposit is paid, so you can confirm." : first ? ` ${nairaEvent(first.left)} confirms it.` : ""}`
      : e.waitingSince ? "They are on the waiting list. The date is not kept for them." : "The date is not held. Someone else can still take it.";
    if (e.sessions.length) buttons.push(button("Confirm the event", () => open("confirm"), depositPaid));
    if (!depositPaid && e.sessions.length) buttons.push(button("Take the deposit", () => go("money"), true));
    if (!e.sessions.length) buttons.push(button("Pick the hall and date", () => open("sessions"), true));
    if (holding) buttons.push(button("Hold it longer", () => open("extend")), button("Let the date go", send("drop_hold")));
    else if (e.sessions.length) buttons.push(button(`Hold the date for ${view.holdDays} days`, send("hold")), button(e.waitingSince ? "Take off the waiting list" : "Put on the waiting list", send("waiting", { waiting: !e.waitingSince })));
    buttons.push(button("They are not booking", () => open("lost")));
  } else if (e.stage === "confirmed") {
    text = `Confirmed. The final number of guests is ${e.guestsFinal == null ? "not agreed yet" : `${e.guestsFinal.toLocaleString("en-NG")}`}.`;
    if (e.guestsFinal == null) buttons.push(button("Agree the final number", () => open("guests")));
    buttons.push(button("The event has started", send("start"), true));
  } else if (e.stage === "in_progress") {
    text = "The event is on. Add anything the organiser asks for to the bill, with their name.";
    buttons.push(button("The event has finished", () => open("finish"), true), button("Go to the bill", () => go("bill")));
  } else if (e.stage === "finished") {
    text = view.closeProblems[0] ?? (m.owed > 0 ? `${nairaEvent(m.owed)} is still owed.` : "Everything is settled. You can close it.");
    buttons.push(button("Go to payments and closing", () => go("money"), true));
  } else if (e.stage === "lost") {
    text = `Not booked: ${e.lostReason ?? "no reason given"}.`;
    buttons.push(button("Open it again", send("reopen")));
  } else if (e.stage === "cancelled") text = `Cancelled: ${e.cancelReason ?? ""}. The hotel charged ${nairaEvent(e.cancelFee ?? 0)}.${view.refundable.bill > 0 ? ` ${nairaEvent(view.refundable.bill)} must be given back.` : ""}`;
  else text = `Closed${e.closedAt ? ` on ${formatMoment(e.closedAt, timeZone)}` : ""}.${e.feedback ? ` The customer gave ${e.feedback.rating} out of 5${e.feedback.comment ? `: "${e.feedback.comment}"` : "."}` : ""}`;

  return (
    <HmsCard id="next" meaning="attention" title="Next step">
      <p className="text-sm text-slate-900">{text}</p>
      {late.length ? <div className="mt-3"><HmsWarning title={`${late.map((s) => s.label).join(", ")} is late`}>{nairaEvent(late.reduce((n, s) => n + s.left, 0))} should have been paid by {formatDay(late[0]!.dueOn!)}.</HmsWarning></div> : null}
      <div className="mt-4 flex flex-wrap gap-2">{buttons}</div>
      <div className="mt-2"><HmsAlert message={action.error} /></div>
    </HmsCard>
  );
}

function Booking({ slug, view, open }: Props & { open: (o: Open) => void }) {
  const { event: e, timeZone } = view;
  const edit = canChangeBill(e.stage);
  const facts: [string, React.ReactNode][] = [
    ["Customer", e.customerName], ["Company", e.company], ["Phone", e.phone ? <a className="text-sky-700 underline" href={`tel:${e.phone}`}>{e.phone}</a> : null], ["Email", e.email ? <a className="text-sky-700 underline" href={`mailto:${e.email}`}>{e.email}</a> : null],
    ["Looked after by", e.ownerName], ["Came from", e.source === "website" ? "The hotel's website" : null], ["Notes", e.notes],
  ];
  const guests: [string, number | null][] = [["Expected", e.guestsExpected], ["Final number", e.guestsFinal], ["Came", e.guestsActual]];
  return (
    <>
      <HmsCard id="customer" meaning="guests" title="Customer" actions={edit ? <button type="button" className={hmsButton.small} onClick={() => open("details")}>Change</button> : null}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className={k === "Notes" ? "whitespace-pre-line sm:col-span-2" : ""}><dt className="text-slate-600">{k}</dt><dd className="text-slate-900">{v}</dd></div>)}</dl>
      </HmsCard>
      <HmsCard id="sessions" meaning="rooms" title="Halls and times" actions={edit && e.stage !== "finished" ? <button type="button" className={hmsButton.small} onClick={() => open("sessions")}>{e.sessions.length ? "Change" : "Add"}</button> : null}>
        {e.sessions.length ? (
          <ul className="divide-y divide-slate-100 text-sm">{e.sessions.map((s) => <li key={s.id} className="py-2"><p className="font-medium text-slate-900">{s.hallName}{s.title ? `, ${s.title}` : ""}</p><p className="text-slate-600">{formatWhen(s.startsAt, s.endsAt, timeZone)}, {LAYOUT_LABEL[s.layout].toLowerCase()}. {s.setupMinutes} minutes to set up, {s.cleanupMinutes} to clean.</p></li>)}</ul>
        ) : <p className="text-sm text-slate-600">No hall picked yet.</p>}
      </HmsCard>
      <HmsCard id="guests" meaning="guests" title="Guests" description="The bill uses the final number, or the number that came if that is higher." actions={edit ? <button type="button" className={hmsButton.small} onClick={() => open("guests")}>Change</button> : null}>
        <dl className="flex flex-wrap gap-6 text-sm">{guests.map(([k, v]) => <div key={k}><dt className="text-slate-600">{k}</dt><dd className="text-lg font-semibold tabular-nums">{v == null ? "Not set" : v.toLocaleString("en-NG")}</dd></div>)}</dl>
      </HmsCard>
      <EventRoomsCard slug={slug} view={view} />
      <HmsCard id="follow" meaning="attention" title="Follow up" actions={<button type="button" className={hmsButton.small} onClick={() => open("follow")}>{e.followUpOn ? "Change" : "Set a reminder"}</button>}>
        <p className="text-sm text-slate-700">{e.followUpOn ? `Call them on ${formatDay(e.followUpOn)}${e.followUpNote ? `: ${e.followUpNote}` : ""}.` : "No reminder set."}{e.repeatsYearly ? " This event comes back every year." : ""}</p>
      </HmsCard>
    </>
  );
}

function History({ view }: { view: EventView }) {
  return (
    <HmsCard id="history" meaning="neutral" title="History">
      <ol className="divide-y divide-slate-100 text-sm">
        {view.event.log.map((l) => <li key={l.id} className="py-2"><p className="text-slate-900">{l.detail}</p><p className="text-xs text-slate-600">{formatMoment(l.at, view.timeZone)}, {l.userName ?? "The system"}{l.approvedName ? `, approved by ${l.approvedName}` : ""}</p></li>)}
      </ol>
    </HmsCard>
  );
}

function BookingDialog({ slug, view, open, onClose }: Props & { open: NonNullable<Open>; onClose: () => void }) {
  const { event: e, money: m, timeZone, customers } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const [f, setF] = useState({
    title: e.title, eventType: e.eventType, customerId: e.customerId ?? "", customerName: e.customerName, company: e.company ?? "", phone: e.phone ?? "", email: e.email ?? "", notes: e.notes ?? "",
    which: (e.stage === "in_progress" || e.stage === "finished" ? "actual" : e.stage === "confirmed" ? "final" : "expected") as "expected" | "final" | "actual", guests: show(e.guestsActual ?? m.guests), reason: LOST_REASONS[0] as string, other: "", on: e.followUpOn ?? "", note: e.followUpNote ?? "", yearly: e.repeatsYearly,
  });
  const [rows, setRows] = useState<SessionRow[]>(() => rowsFrom(e.sessions, timeZone));
  const [check, setCheck] = useState<SessionCheck | null>(null);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const run = async (body: object, done?: (a: Record<string, unknown>) => void) => {
    const a = await action.send(body);
    if (!a || a.error) return;
    done?.(a);
    onClose();
  };
  const common = { action, onClose };
  const text = (key: "title" | "customerName" | "company" | "phone" | "email", label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => <Field id={`d-${key}`} label={label} optional={!props.required}><input id={`d-${key}`} maxLength={key === "phone" ? 40 : 120} value={f[key]} onChange={(x) => set({ [key]: x.target.value })} className={hmsInput} {...props} /></Field>;

  switch (open) {
    case "details":
      return (
        <EventDialog {...common} title="Customer and event" submit="Save" onSubmit={() => void run({ action: "details", details: { title: f.title, eventType: f.eventType, customerId: f.customerId || null, customerName: f.customerName, company: f.company, phone: f.phone, email: f.email, notes: f.notes } })}>
          {text("title", "Name of the event", { required: true })}
          <Field id="d-type" label="Type"><select id="d-type" value={f.eventType} onChange={(x) => set({ eventType: x.target.value })} className={hmsInput}>{EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}</select></Field>
          {text("customerName", "Customer's name", { required: true })}
          {text("company", "Company or group")}
          {text("phone", "Phone", { type: "tel" })}
          {text("email", "Email", { type: "email" })}
          {customers.length ? <Field id="d-acc" label="Customer account" optional><select id="d-acc" value={f.customerId} onChange={(x) => set({ customerId: x.target.value })} className={hmsInput}><option value="">None</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : null}
          <Field id="d-notes" label="Notes for the team" optional><textarea id="d-notes" rows={3} maxLength={4000} value={f.notes} onChange={(x) => set({ notes: x.target.value })} className={hmsInput} /></Field>
        </EventDialog>
      );
    case "sessions": {
      const live = isLiveStage(e.stage);
      return (
        <EventDialog {...common} wide title="Halls and times" description={live ? "Every department is told about the change." : "Saving a free date keeps the hold, if there is one."} submit="Save" disabled={!rowsReady(rows) || (live && (Boolean(check?.clashes.length) || !rows.length))} onSubmit={() => void run({ action: "sessions", sessions: toSessions(rows, timeZone), hold: !live && (view.hasHall || !e.sessions.length) && !check?.clashes.length })}>
          <SessionsEditor slug={slug} halls={view.halls} rows={rows} onChange={setRows} timeZone={timeZone} guests={m.guests} eventId={e.id} onCheck={setCheck} />
        </EventDialog>
      );
    }
    case "guests":
    case "finish": {
      const which = open === "finish" ? "actual" : f.which;
      return (
        <EventDialog {...common} title={open === "finish" ? "How many guests came?" : "Guests"} description={open === "finish" ? "The bill goes up if more came than agreed." : undefined} submit={open === "finish" ? "Finish the event" : "Save"} disabled={open !== "finish" && num(f.guests) <= 0}
          onSubmit={async (pin) => {
            const a = await action.send({ action: "guests", which, guests: num(f.guests), pin }, { refresh: open !== "finish" });
            if (!a || a.error) return;
            if (open === "finish") await run({ action: "finish" });
            else onClose();
          }}>
          {open === "guests" && isLiveStage(e.stage) ? <Field id="g-which" label="Which number"><select id="g-which" value={f.which} onChange={(x) => set({ which: x.target.value as typeof f.which })} className={hmsInput}><option value="final">Final number the customer agreed</option>{e.stage !== "confirmed" ? <option value="actual">Number that came</option> : null}</select></Field> : null}
          <Field id="g-n" label="Number of guests"><NumberInput id="g-n" required decimals={false} value={f.guests} onChange={(guests) => set({ guests })} /></Field>
        </EventDialog>
      );
    }
    case "extend":
      return <EventDialog {...common} title="Hold it longer?" description={`Keeps the date for another ${view.holdDays} days. After the first time, a manager must agree.`} submit="Hold it longer" onSubmit={(pin) => void run({ action: "extend_hold", pin })} />;
    case "confirm": {
      const paid = m.totals.total > 0 && m.stages[0] !== undefined && m.stages[0].left <= 0;
      return (
        <EventDialog {...common} title="Confirm the event?" description={paid ? "The deposit is paid. The date is locked and every department gets the event sheet." : "The deposit is not paid. A manager or head of department must agree to go ahead."} submit="Confirm it"
          onSubmit={(pin) => void run({ action: "confirm", pin }, (a) => { const short = (a.shortages as unknown[] | undefined)?.length ?? 0; toastSuccess("Event confirmed", short ? "Some equipment is short. See Getting ready." : "Every department has been told."); })} />
      );
    }
    case "lost":
      return (
        <EventDialog {...common} title="They are not booking" description="The date goes back on sale." submit="Save" onSubmit={() => void run({ action: "lost", reason: f.reason === "Other" && f.other.trim() ? f.other.trim() : f.reason })}>
          <Field id="l-why" label="Why"><select id="l-why" value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput}>{LOST_REASONS.map((r) => <option key={r}>{r}</option>)}</select></Field>
          {f.reason === "Other" ? <Field id="l-other" label="Tell us more" optional><input id="l-other" maxLength={200} value={f.other} onChange={(x) => set({ other: x.target.value })} className={hmsInput} /></Field> : null}
        </EventDialog>
      );
    case "follow":
      return (
        <EventDialog {...common} title="Follow up" submit="Save" onSubmit={() => void run({ action: "follow_up", on: f.on || null, note: f.note, repeatsYearly: f.yearly })}>
          <Field id="f-on" label="Remind us on" optional><input id="f-on" type="date" min={view.today} value={f.on} onChange={(x) => set({ on: x.target.value })} className={hmsInput} /></Field>
          <Field id="f-note" label="What to say" optional><input id="f-note" maxLength={500} value={f.note} onChange={(x) => set({ note: x.target.value })} className={hmsInput} /></Field>
          <Check checked={f.yearly} onChange={(yearly) => set({ yearly })}>This event comes back every year. Remind us before the next one.</Check>
          {view.quotes.length ? null : <HmsPill tone="slate">No quote made yet</HmsPill>}
        </EventDialog>
      );
  }
}
