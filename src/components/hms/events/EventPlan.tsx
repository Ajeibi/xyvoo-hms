"use client";

import { useState } from "react";
import Link from "next/link";
import { toastSuccess } from "@/lib/app-toast";
import { HmsAlert, HmsCard, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import type { EventView } from "@/lib/hms/events/view";
import { EVENT_DEPARTMENTS, EVENT_DEPARTMENT_LABEL, canChangeBill, formatMoment, isLiveStage, localToIso, menuPortions, nairaEvent, type EventContact, type EventDepartment, type EventVendor } from "@/lib/hms/events/shared";
import { Check, Choice, EventDialog, Field, NumberInput, num, show, useEventAction } from "./kit";

type Props = { slug: string; view: EventView };

/** What the hotel has to get ready: the menu, people to call, tasks and stock. */
export function EventPlanPanel({ slug, view }: Props) {
  const { event: e, can, shortages } = view;
  const [open, setOpen] = useState<null | "plan" | "task" | "stock">(null);
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const sheet = useEventAction("/api/hotel/events/sheet", slug);
  const edit = can.edit && canChangeBill(e.stage);
  const live = isLiveStage(e.stage);
  const needs = view.stock?.needs ?? [];
  return (
    <>
      {shortages.length ? (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">The hotel does not own enough for that time</p>
          <ul className="mt-1 list-disc pl-5">{shortages.map((s) => <li key={s.itemId}>{s.itemName}: {s.needed.toLocaleString("en-NG")} needed, {s.owned.toLocaleString("en-NG")} owned ({s.events.map((x) => x.code).join(", ")}). Hire the rest.</li>)}</ul>
        </div>
      ) : null}
      <HmsCard id="menu" meaning="food" title="Menu and people" actions={<div className="flex flex-wrap gap-2"><a className={hmsButton.small} href={`/hms-print/${slug}/event/${e.id}?doc=sheet`} target="_blank" rel="noreferrer">Print the event sheet</a>{edit ? <button type="button" className={hmsButton.small} onClick={() => setOpen("plan")}>Change</button> : null}</div>}>
        <div className="grid gap-6 text-sm lg:grid-cols-2">
          <div>
            <h3 className="mb-1 font-semibold text-slate-900">Menu</h3>
            {e.menu.length ? <ul className="divide-y divide-slate-100">{e.menu.map((x) => <li key={x.id} className="flex justify-between gap-3 py-2"><span>{x.name}{x.serveAt ? <span className="text-slate-600">, at {x.serveAt}</span> : null}{x.notes ? <span className="block text-xs text-slate-600">{x.notes}</span> : null}</span><span className="whitespace-nowrap tabular-nums">{menuPortions(x, view.money.guests).toLocaleString("en-NG")} portions</span></li>)}</ul> : <p className="text-slate-600">No food planned yet.</p>}
            {e.dietaryNotes ? <p className="mt-2 rounded-lg bg-amber-50 p-2 text-amber-950"><strong>Dietary notes:</strong> {e.dietaryNotes}</p> : null}
          </div>
          <div className="space-y-4">
            <People title="People to call" list={e.contacts.map((c) => ({ name: c.name, note: c.role, phone: c.phone }))} empty="No contacts yet." />
            {view.outsideVendorsAllowed || e.vendors.length ? <People title="Outside vendors" list={e.vendors.map((v) => ({ name: v.name, note: v.service, phone: v.phone }))} empty="None." /> : null}
          </div>
        </div>
      </HmsCard>

      <HmsCard id="tasks" meaning="team" title="Tasks" description={live ? undefined : "The tasks for each department are made when the event is confirmed."} actions={can.edit && live ? <button type="button" className={hmsButton.small} onClick={() => setOpen("task")}>Add a task</button> : null}>
        <HmsAlert message={action.error || sheet.error} />
        {e.tasks.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {e.tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <Check checked={Boolean(t.doneAt)} disabled={!can.edit || sheet.busy || !live} onChange={(done) => void sheet.send({ action: "task", eventId: e.id, taskId: t.id, done })}><span className={t.doneAt ? "text-slate-500 line-through" : "text-slate-900"}>{t.title}</span></Check>
                  <p className="pl-6 text-xs text-slate-600">{EVENT_DEPARTMENT_LABEL[t.department as EventDepartment] ?? t.department}{t.doneAt ? `, done by ${t.doneByName ?? "staff"}` : t.dueAt ? `, by ${formatMoment(t.dueAt, view.timeZone)}` : ""}</p>
                </div>
                {can.edit && !t.doneAt && live ? (
                  <div className="flex gap-1">
                    {t.department === "maintenance" ? t.workOrderId ? <HmsPill tone="blue">Work order made</HmsPill> : <button type="button" className={hmsButton.quiet} disabled={action.busy} onClick={async () => { const a = await action.send({ action: "work_order", taskId: t.id }); if (a && !a.error) toastSuccess("Work order made"); }}>Make a work order</button> : null}
                    <button type="button" className={hmsButton.quiet} disabled={action.busy} aria-label={`Remove ${t.title}`} onClick={() => void action.send({ action: "remove_task", taskId: t.id })}>Remove</button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">No tasks yet.</p>}
      </HmsCard>

      {view.stock ? (
        <HmsCard id="stock" meaning="stock" title="Stock for the kitchen" description="Worked out from the recipes of the dishes on the menu." actions={live && needs.length ? <button type="button" className={hmsButton.small} onClick={() => setOpen("stock")}>Ask the store</button> : null}>
          {needs.length ? <ul className="divide-y divide-slate-100 text-sm">{needs.map((n) => <li key={n.itemId} className="flex justify-between gap-3 py-2"><span>{n.name}</span><span className="tabular-nums">{n.needed.toLocaleString("en-NG")} {n.unit}{n.requested ? <span className="text-slate-600">, {n.requested.toLocaleString("en-NG")} asked for</span> : null}</span></li>)}</ul> : <p className="text-sm text-slate-600">Nothing to work out yet.</p>}
          {view.stock.noRecipe.length ? <p className="mt-2 text-sm text-slate-600">No recipe, so not counted: {view.stock.noRecipe.join(", ")}.</p> : null}
          {view.stock.requests.length ? <p className="mt-2 text-sm text-slate-700">Requests sent: {view.stock.requests.map((r) => `${r.number} (${r.status.replaceAll("_", " ")})`).join(", ")}</p> : null}
        </HmsCard>
      ) : null}
      {open === "plan" ? <PlanDialog slug={slug} view={view} onClose={() => setOpen(null)} /> : open === "task" ? <TaskDialog slug={slug} view={view} onClose={() => setOpen(null)} /> : open === "stock" ? <StockDialog slug={slug} view={view} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function People({ title, list, empty }: { title: string; list: { name: string; note: string; phone: string }[]; empty: string }) {
  return (
    <div>
      <h3 className="mb-1 font-semibold text-slate-900">{title}</h3>
      {list.length ? <ul className="space-y-1">{list.map((p, i) => <li key={i}>{p.name}{p.note ? <span className="text-slate-600">, {p.note}</span> : null}{p.phone ? <>, <a className="text-sky-700 underline" href={`tel:${p.phone}`}>{p.phone}</a></> : null}</li>)}</ul> : <p className="text-slate-600">{empty}</p>}
    </div>
  );
}

function PlanDialog({ slug, view, onClose }: Props & { onClose: () => void }) {
  const { event: e, dishes } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const [menu, setMenu] = useState(() => e.menu.map((x) => ({ ...x, perGuest: show(x.perGuest) })));
  const [notes, setNotes] = useState(e.dietaryNotes ?? "");
  const [contacts, setContacts] = useState<EventContact[]>(e.contacts);
  const [vendors, setVendors] = useState<EventVendor[]>(e.vendors);
  const at = <T,>(list: T[], i: number, patch: Partial<T>) => list.map((x, n) => (n === i ? { ...x, ...patch } : x));
  return (
    <EventDialog wide action={action} title="Menu and people" description="The kitchen, store and restaurant are told when the menu changes." submit="Save" onClose={onClose}
      onSubmit={async () => { const a = await action.send({ action: "plan", menu: menu.map((x) => ({ ...x, perGuest: num(x.perGuest) })), dietaryNotes: notes, contacts, vendors }); if (a && !a.error) onClose(); }}>
      <fieldset className="space-y-3">
        <legend className="mb-2 font-semibold text-slate-900">Menu</legend>
        {menu.map((x, i) => (
          <div key={x.id} className="grid items-end gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
            <Field id={`pl-m${i}`} label="Dish"><input id={`pl-m${i}`} required list="pl-dishes" maxLength={200} value={x.name} onChange={(v) => setMenu(at(menu, i, { name: v.target.value, menuItemId: dishes.find((d) => d.name.toLowerCase() === v.target.value.trim().toLowerCase())?.id ?? null }))} className={hmsInput} /></Field>
            <Field id={`pl-g${i}`} label="Per guest"><NumberInput id={`pl-g${i}`} required value={x.perGuest} onChange={(perGuest) => setMenu(at(menu, i, { perGuest }))} /></Field>
            <Field id={`pl-t${i}`} label="Serve at"><input id={`pl-t${i}`} type="time" value={x.serveAt} onChange={(v) => setMenu(at(menu, i, { serveAt: v.target.value }))} className={hmsInput} /></Field>
            <button type="button" className={hmsButton.quiet} aria-label={`Remove ${x.name || "dish"}`} onClick={() => setMenu(menu.filter((_, n) => n !== i))}>Remove</button>
            <div className="sm:col-span-4"><Field id={`pl-n${i}`} label="Note" optional><input id={`pl-n${i}`} maxLength={300} value={x.notes} onChange={(v) => setMenu(at(menu, i, { notes: v.target.value }))} className={hmsInput} /></Field></div>
          </div>
        ))}
        <datalist id="pl-dishes">{dishes.map((d) => <option key={d.id} value={d.name} />)}</datalist>
        <button type="button" className={hmsButton.small} onClick={() => setMenu([...menu, { id: crypto.randomUUID(), name: "", menuItemId: null, perGuest: "1", serveAt: "", notes: "" }])}>Add a dish</button>
      </fieldset>
      <Field id="pl-diet" label="Dietary notes" optional><textarea id="pl-diet" rows={2} maxLength={2000} placeholder="Allergies, vegetarian, halal" value={notes} onChange={(v) => setNotes(v.target.value)} className={hmsInput} /></Field>
      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold text-slate-900">People to call</legend>
        {contacts.map((c, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <input aria-label="Name" required placeholder="Name" maxLength={120} value={c.name} onChange={(v) => setContacts(at(contacts, i, { name: v.target.value }))} className={hmsInput} />
            <input aria-label="Role" placeholder="Role, such as planner" maxLength={120} value={c.role} onChange={(v) => setContacts(at(contacts, i, { role: v.target.value }))} className={hmsInput} />
            <input aria-label="Phone" type="tel" placeholder="Phone" maxLength={40} value={c.phone} onChange={(v) => setContacts(at(contacts, i, { phone: v.target.value }))} className={hmsInput} />
            <button type="button" className={hmsButton.quiet} aria-label={`Remove ${c.name || "contact"}`} onClick={() => setContacts(contacts.filter((_, n) => n !== i))}>Remove</button>
          </div>
        ))}
        <button type="button" className={hmsButton.small} onClick={() => setContacts([...contacts, { name: "", role: "", phone: "" }])}>Add a person</button>
      </fieldset>
      {view.outsideVendorsAllowed || vendors.length ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-semibold text-slate-900">Outside vendors</legend>
          {vendors.map((c, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <input aria-label="Vendor's name" required placeholder="Name" maxLength={120} value={c.name} onChange={(v) => setVendors(at(vendors, i, { name: v.target.value }))} className={hmsInput} />
              <input aria-label="Service" placeholder="Service, such as DJ" maxLength={120} value={c.service} onChange={(v) => setVendors(at(vendors, i, { service: v.target.value }))} className={hmsInput} />
              <input aria-label="Vendor's phone" type="tel" placeholder="Phone" maxLength={40} value={c.phone} onChange={(v) => setVendors(at(vendors, i, { phone: v.target.value }))} className={hmsInput} />
              <button type="button" className={hmsButton.quiet} aria-label={`Remove ${c.name || "vendor"}`} onClick={() => setVendors(vendors.filter((_, n) => n !== i))}>Remove</button>
            </div>
          ))}
          {view.outsideVendorsAllowed ? <button type="button" className={hmsButton.small} onClick={() => setVendors([...vendors, { name: "", service: "", phone: "" }])}>Add a vendor</button> : null}
        </fieldset>
      ) : null}
    </EventDialog>
  );
}

function TaskDialog({ slug, view, onClose }: Props & { onClose: () => void }) {
  const action = useEventAction(`/api/hotel/events/${view.event.id}`, slug);
  const [f, setF] = useState({ department: "events" as EventDepartment, title: "", due: "" });
  return (
    <EventDialog action={action} title="Add a task" submit="Add it" onClose={onClose} onSubmit={async () => { const [d, t] = f.due.split("T"); const a = await action.send({ action: "add_task", department: f.department, title: f.title, dueAt: d && t ? localToIso(d, t, view.timeZone) : null }); if (a && !a.error) onClose(); }}>
      <Field id="t-dep" label="Department"><select id="t-dep" value={f.department} onChange={(x) => setF({ ...f, department: x.target.value as EventDepartment })} className={hmsInput}>{EVENT_DEPARTMENTS.map((d) => <option key={d} value={d}>{EVENT_DEPARTMENT_LABEL[d]}</option>)}</select></Field>
      <Field id="t-title" label="Task"><input id="t-title" required maxLength={200} value={f.title} onChange={(x) => setF({ ...f, title: x.target.value })} className={hmsInput} /></Field>
      <Field id="t-due" label="Ready by" optional><input id="t-due" type="datetime-local" value={f.due} onChange={(x) => setF({ ...f, due: x.target.value })} className={hmsInput} /></Field>
    </EventDialog>
  );
}

function StockDialog({ slug, view, onClose }: Props & { onClose: () => void }) {
  const stock = view.stock!;
  const action = useEventAction(`/api/hotel/events/${view.event.id}`, slug);
  const [from, setFrom] = useState(stock.locations.length === 1 ? stock.locations[0]!.id : "");
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(stock.needs.map((n) => [n.itemId, show(Math.max(0, Math.round((n.needed - n.requested) * 1000) / 1000))])));
  const lines = stock.needs.map((n) => ({ itemId: n.itemId, qty: num(qty[n.itemId] ?? "") })).filter((l) => l.qty > 0);
  return (
    <EventDialog action={action} title="Ask the store" description="The store sees this with their other stock requests." submit="Send the request" disabled={!lines.length} onClose={onClose} onSubmit={async () => { const a = await action.send({ action: "request_stock", fromLocationId: from, lines }); if (a && !a.error) { toastSuccess("Request sent to the store"); onClose(); } }}>
      <Field id="k-from" label="From"><select id="k-from" required value={from} onChange={(x) => setFrom(x.target.value)} className={hmsInput}><option value="">Choose a store</option>{stock.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
      {stock.needs.map((n) => <Field key={n.itemId} id={`k-${n.itemId}`} label={`${n.name}${n.unit ? ` (${n.unit})` : ""}`} hint={n.requested ? `${n.requested.toLocaleString("en-NG")} already asked for` : undefined}><NumberInput id={`k-${n.itemId}`} value={qty[n.itemId] ?? ""} onChange={(v) => setQty({ ...qty, [n.itemId]: v })} /></Field>)}
    </EventDialog>
  );
}

const PAID_BY = { organiser: "The organiser pays for every room", some: "The organiser pays for some rooms", guests: "Each guest pays" } as const;

/** The group of rooms that goes with the event. The rooms keep their own bills. */
export function EventRoomsCard({ slug, view }: Props) {
  const { event: e, rooms, groups } = view;
  const [open, setOpen] = useState(false);
  const ended = e.stage === "lost" || e.stage === "cancelled" || e.stage === "closed";
  if (ended && !rooms) return null;
  return (
    <HmsCard id="rooms" meaning="rooms" title="Rooms for the guests" actions={view.can.edit && !ended ? <button type="button" className={hmsButton.small} onClick={() => setOpen(true)}>{rooms ? "Change" : "Link a group booking"}</button> : null}>
      {rooms ? (
        <div className="text-sm">
          <p className="text-slate-900"><Link className="font-medium text-sky-700 underline" href={`/hms/${slug}/frontdesk/groups`}>{rooms.name}</Link>, {rooms.rooms.length} {rooms.rooms.length === 1 ? "room" : "rooms"}. {rooms.paidBy ? PAID_BY[rooms.paidBy] : ""}.</p>
          <ul className="mt-2 divide-y divide-slate-100">{rooms.rooms.map((r) => <li key={r.reservationId} className="flex justify-between gap-3 py-2"><span>{r.guestName}<span className="text-slate-600">, {r.roomCode ? `room ${r.roomCode}` : "no room yet"}</span></span><span className="tabular-nums">{nairaEvent(r.balance)} {r.organiserPays ? <HmsPill tone="blue">Organiser pays</HmsPill> : null}</span></li>)}</ul>
          {rooms.organiserOwes > 0 ? <p className="mt-2 font-medium">The organiser still owes {nairaEvent(rooms.organiserOwes)} for rooms. The front desk takes it on the room bills.</p> : null}
        </div>
      ) : <p className="text-sm text-slate-600">{groups.length ? "No rooms are linked." : "No rooms are linked. The front desk makes the group booking first."}</p>}
      {open ? <RoomsDialog slug={slug} view={view} onClose={() => setOpen(false)} /> : null}
    </HmsCard>
  );
}

function RoomsDialog({ slug, view, onClose }: Props & { onClose: () => void }) {
  const { event: e, rooms, groups } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const [groupId, setGroupId] = useState(e.roomGroupId ?? "");
  const [paidBy, setPaidBy] = useState<keyof typeof PAID_BY>((e.roomsPaidBy as keyof typeof PAID_BY | null) ?? "guests");
  const [ids, setIds] = useState<string[]>(e.organiserRoomIds);
  const known = rooms && rooms.groupId === groupId ? rooms.rooms : [];
  return (
    <EventDialog action={action} title="Rooms for the guests" submit="Save" onClose={onClose} onSubmit={async () => { const a = await action.send({ action: "link_rooms", groupId: groupId || null, paidBy, organiserRoomIds: ids }); if (a && !a.error) onClose(); }}>
      <Field id="r-group" label="Group booking"><select id="r-group" value={groupId} onChange={(x) => { setGroupId(x.target.value); setIds([]); }} className={hmsInput}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
      {groupId ? <Choice label="Who pays" value={paidBy} options={(Object.keys(PAID_BY) as (keyof typeof PAID_BY)[]).map((value) => ({ value, label: PAID_BY[value] }))} onChange={setPaidBy} /> : null}
      {groupId && paidBy === "some" ? known.length ? known.map((r) => <Check key={r.reservationId} checked={ids.includes(r.reservationId)} onChange={(on) => setIds(on ? [...ids, r.reservationId] : ids.filter((x) => x !== r.reservationId))}>{r.guestName}{r.roomCode ? `, room ${r.roomCode}` : ""}</Check>) : <p className="text-sm text-slate-600">Save first, then open this again to pick the rooms.</p> : null}
    </EventDialog>
  );
}
