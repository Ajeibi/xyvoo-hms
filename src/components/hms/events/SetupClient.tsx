"use client";

import { useState } from "react";
import { Building2, ListChecks, Package, Plus, Settings2, Tag, Trash2 } from "lucide-react";
import { HmsCard, HmsEmptyState, HmsPill, HmsStatus, HmsAlert, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { HmsFilterChips } from "@/components/hms/hms-ui-client";
import type { EventItem, EventPackage, EventSettings, Hall } from "@/lib/hms/events/spaces";
import {
  CHARGE_SCOPES, CHARGE_SCOPE_LABEL, DEFAULT_TASKS, EVENT_DEPARTMENTS, EVENT_DEPARTMENT_LABEL, EVENT_TYPES, EVENT_TYPE_LABEL, LAYOUTS, LAYOUT_LABEL, nairaEvent,
  type ChargeScope, type DayKind, type EventDepartment, type RateSet, type TaskTemplate,
} from "@/lib/hms/events/shared";
import { Check, Choice, EventDialog, EventPhotos, Field, NumberInput, num, numOrNull, show, useEventAction, type EventAction } from "./kit";

type Tab = "halls" | "items" | "packages" | "rules" | "tasks";

export function SetupClient({ slug, halls, items, packages, settings }: { slug: string; halls: Hall[]; items: EventItem[]; packages: EventPackage[]; settings: EventSettings }) {
  const action = useEventAction("/api/hotel/events/setup", slug);
  const [tab, setTab] = useState<Tab>("halls");
  const [hall, setHall] = useState<Hall | "new" | null>(null);
  const [item, setItem] = useState<EventItem | "new" | null>(null);
  const [pack, setPack] = useState<EventPackage | "new" | null>(null);
  const [removing, setRemoving] = useState<Hall | null>(null);

  return (
    <>
      <HmsFilterChips<Tab>
        label="Setup sections"
        value={tab}
        onChange={(t) => { action.reset(); setTab(t); }}
        options={[
          { value: "halls", label: "Halls", count: halls.length },
          { value: "items", label: "Price list", count: items.length },
          { value: "packages", label: "Packages", count: packages.length },
          { value: "rules", label: "Rules and charges" },
          { value: "tasks", label: "Task lists" },
        ]}
      />

      {tab === "halls" ? (
        <HmsCard id="halls" icon={Building2} meaning="rooms" title="Halls" description="A big hall that splits is its own hall, made of the smaller ones. Booking either blocks the other." actions={<button type="button" className={hmsButton.primary} onClick={() => setHall("new")}><Plus className="h-4 w-4" aria-hidden />Add a hall</button>}>
          {halls.length ? (
            <ul className="divide-y divide-slate-100">
              {halls.map((h) => {
                const most = Math.max(0, ...h.layouts.map((l) => l.capacity));
                const n = h.prices.normal;
                return (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">
                        {h.name} {h.status === "paused" ? <HmsPill tone="amber">Paused</HmsPill> : null}
                      </p>
                      <p className="text-sm text-slate-600">
                        {[h.area, most ? `up to ${most.toLocaleString("en-NG")} guests` : null, n?.fullDay ? `${nairaEvent(n.fullDay)} a day` : n?.hourly ? `${nairaEvent(n.hourly)} an hour` : "No price set"].filter(Boolean).join(" · ")}
                      </p>
                      {h.partIds.length ? <p className="text-sm text-slate-600">Made of {h.partIds.map((id) => halls.find((x) => x.id === id)?.name ?? "a hall").join(" and ")}</p> : null}
                    </div>
                    <div className="flex gap-1">
                      <button type="button" className={hmsButton.small} onClick={() => setHall(h)}>Change<span className="sr-only"> {h.name}</span></button>
                      <button type="button" className={hmsButton.danger} onClick={() => setRemoving(h)}>Delete<span className="sr-only"> {h.name}</span></button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <HmsEmptyState bare icon={Building2} meaning="rooms" title="No halls yet" description="Add each hall or open space you let out, with how many people it holds and its prices." />
          )}
        </HmsCard>
      ) : null}

      {tab === "items" ? (
        <HmsCard id="items" icon={Tag} meaning="money" title="Price list" description="Chairs, sound, projector, decoration, food per plate: anything added to an event's bill." actions={<button type="button" className={hmsButton.primary} onClick={() => setItem("new")}><Plus className="h-4 w-4" aria-hidden />Add an item</button>}>
          {items.length ? (
            <ul className="divide-y divide-slate-100">
              {items.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-slate-900">{i.name} {i.active ? null : <HmsPill>Not in use</HmsPill>}</p>
                    <p className="text-sm text-slate-600">
                      {nairaEvent(i.price)}{i.unit ? ` per ${i.unit}` : ""}{i.perGuest ? ", for each guest" : ""} · {i.revenue === "food" ? "Food and drink" : "Hall and extras"}
                      {i.hotelOwned && i.ownedQuantity != null ? ` · hotel owns ${i.ownedQuantity}` : ""}
                    </p>
                  </div>
                  <button type="button" className={hmsButton.small} onClick={() => setItem(i)}>Change<span className="sr-only"> {i.name}</span></button>
                </li>
              ))}
            </ul>
          ) : (
            <HmsEmptyState bare icon={Tag} meaning="money" title="Nothing on the price list" description="Add what you charge for besides the hall. Say how many the hotel owns to be warned when two events need the same chairs." />
          )}
        </HmsCard>
      ) : null}

      {tab === "packages" ? (
        <HmsCard id="packages" icon={Package} meaning="food" title="Packages" description="One price that covers several things, per guest or for the whole event." actions={<button type="button" className={hmsButton.primary} onClick={() => setPack("new")}><Plus className="h-4 w-4" aria-hidden />Add a package</button>}>
          {packages.length ? (
            <ul className="divide-y divide-slate-100">
              {packages.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-slate-900">{p.name} {p.active ? null : <HmsPill>Not in use</HmsPill>}</p>
                    <p className="text-sm text-slate-600">
                      {nairaEvent(p.price)} {p.priceKind === "per_guest" ? "per guest" : "for the event"}{p.minGuests > 1 ? `, at least ${p.minGuests} guests` : ""} · {p.includesHall ? "hall included" : "hall charged apart"} · {p.items.length} {p.items.length === 1 ? "thing" : "things"} included
                    </p>
                  </div>
                  <button type="button" className={hmsButton.small} onClick={() => setPack(p)}>Change<span className="sr-only"> {p.name}</span></button>
                </li>
              ))}
            </ul>
          ) : (
            <HmsEmptyState bare icon={Package} meaning="food" title="No packages yet" description="For example, a wedding package with the hall, food, chairs and sound at one price per guest." />
          )}
        </HmsCard>
      ) : null}

      {tab === "rules" ? <RulesForm settings={settings} action={action} /> : null}
      {tab === "tasks" ? <TasksForm settings={settings} action={action} /> : null}

      {hall ? <HallDialog slug={slug} hall={hall === "new" ? null : hall} halls={halls} action={action} onClose={() => setHall(null)} /> : null}
      {item ? <ItemDialog item={item === "new" ? null : item} action={action} onClose={() => setItem(null)} /> : null}
      {pack ? <PackageDialog pack={pack === "new" ? null : pack} items={items} action={action} onClose={() => setPack(null)} /> : null}
      {removing ? (
        <EventDialog title={`Delete ${removing.name}?`} description="A hall with bookings can't be deleted. Pause it instead." submit="Delete the hall" danger action={action} onClose={() => setRemoving(null)}
          onSubmit={async () => { const a = await action.send({ action: "delete_hall", id: removing.id }); if (a && !a.error) setRemoving(null); }} />
      ) : null}
    </>
  );
}

const DAY_LABEL: Record<DayKind, string> = { normal: "Normal days", weekend: "Weekends", holiday: "Public holidays" };
const RATE_LABEL = { hourly: "One hour", halfDay: "Half day", fullDay: "Full day", extraHour: "Each extra hour" } as const;
const DAYS: DayKind[] = ["normal", "weekend", "holiday"];
const RATES = Object.keys(RATE_LABEL) as (keyof typeof RATE_LABEL)[];

function HallDialog({ slug, hall, halls, action, onClose }: { slug: string; hall: Hall | null; halls: Hall[]; action: EventAction; onClose: () => void }) {
  const [f, setF] = useState({
    name: hall?.name ?? "", area: hall?.area ?? "", description: hall?.description ?? "", status: hall?.status ?? ("active" as Hall["status"]),
    minHours: show(hall?.minHours || null), setup: show(hall?.setupMinutes ?? 60), cleanup: show(hall?.cleanupMinutes ?? 60),
  });
  const [prices, setPrices] = useState<Record<DayKind, Record<keyof typeof RATE_LABEL, string>>>(() =>
    Object.fromEntries(DAYS.map((d) => [d, Object.fromEntries(RATES.map((r) => [r, show(hall?.prices[d]?.[r])]))])) as Record<DayKind, Record<keyof typeof RATE_LABEL, string>>,
  );
  const [fits, setFits] = useState<Record<string, string>>(() => Object.fromEntries((hall?.layouts ?? []).map((l) => [l.layout, String(l.capacity)])));
  const [parts, setParts] = useState<string[]>(hall?.partIds ?? []);
  const [photos, setPhotos] = useState<string[]>(hall?.photos ?? []);
  // A hall that is part of another can't itself be made of parts.
  const others = halls.filter((h) => h.id !== hall?.id && !h.partIds.length);

  async function save() {
    const rates = Object.fromEntries(DAYS.map((d) => [d, Object.fromEntries(RATES.map((r) => [r, numOrNull(prices[d][r])])) as RateSet]));
    const a = await action.send({
      action: "save_hall",
      hall: {
        ...(hall ? { id: hall.id } : {}), name: f.name, area: f.area, description: f.description, status: f.status, prices: rates,
        minHours: num(f.minHours), setupMinutes: num(f.setup), cleanupMinutes: num(f.cleanup), photos,
        layouts: LAYOUTS.filter((l) => num(fits[l] ?? "") > 0).map((l) => ({ layout: l, capacity: num(fits[l]) })), partIds: parts,
      },
    });
    if (a && !a.error) onClose();
  }

  return (
    <EventDialog wide title={hall ? `Change ${hall.name}` : "Add a hall"} description="New prices apply to new bookings only." submit="Save the hall" action={action} onSubmit={save} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="hall-name" label="Name"><input id="hall-name" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={hmsInput} /></Field>
        <Field id="hall-area" label="Where it is" optional><input id="hall-area" maxLength={120} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} placeholder="Ground floor" className={hmsInput} /></Field>
      </div>
      <Field id="hall-desc" label="Description" optional hint="Customers see this on the website when enquiries are on."><textarea id="hall-desc" rows={2} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className={hmsInput} /></Field>

      <fieldset>
        <legend className="mb-1 text-sm font-medium text-slate-800">How many guests fit</legend>
        <p className="mb-2 text-xs text-slate-600">Leave a layout empty if the hall is never set that way.</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {LAYOUTS.map((l) => (
            <Field key={l} id={`fit-${l}`} label={LAYOUT_LABEL[l]}><NumberInput id={`fit-${l}`} decimals={false} value={fits[l] ?? ""} onChange={(v) => setFits({ ...fits, [l]: v })} /></Field>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-1 text-sm font-medium text-slate-800">Prices in naira</legend>
        <p className="mb-2 text-xs text-slate-600">Empty weekend and holiday prices use the normal ones.</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead>
              <tr className="text-left text-slate-600"><th scope="col" className="pb-1 pr-2 font-medium">Day</th>{RATES.map((r) => <th key={r} scope="col" className="pb-1 pr-2 font-medium">{RATE_LABEL[r]}</th>)}</tr>
            </thead>
            <tbody>
              {DAYS.map((d) => (
                <tr key={d}>
                  <th scope="row" className="py-1 pr-2 text-left font-medium text-slate-800">{DAY_LABEL[d]}</th>
                  {RATES.map((r) => (
                    <td key={r} className="py-1 pr-2"><NumberInput aria-label={`${DAY_LABEL[d]}: ${RATE_LABEL[r]}`} value={prices[d][r]} onChange={(v) => setPrices({ ...prices, [d]: { ...prices[d], [r]: v } })} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="hall-min" label="Shortest booking (hours)" optional hint="Empty means one hour."><NumberInput id="hall-min" value={f.minHours} onChange={(v) => setF({ ...f, minHours: v })} /></Field>
        <Field id="hall-setup" label="Setup before (minutes)"><NumberInput id="hall-setup" decimals={false} value={f.setup} onChange={(v) => setF({ ...f, setup: v })} /></Field>
        <Field id="hall-clean" label="Clean-up after (minutes)"><NumberInput id="hall-clean" decimals={false} value={f.cleanup} onChange={(v) => setF({ ...f, cleanup: v })} /></Field>
      </div>

      {others.length ? (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-800">Is this hall made of smaller halls?</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {others.map((h) => <Check key={h.id} checked={parts.includes(h.id)} onChange={(on) => setParts(on ? [...parts, h.id] : parts.filter((x) => x !== h.id))}>{h.name}</Check>)}
          </div>
        </fieldset>
      ) : null}

      <div>
        <p className="mb-1 text-sm font-medium text-slate-800">Photos</p>
        <EventPhotos slug={slug} photos={photos} onChange={setPhotos} max={8} />
      </div>
      <Check checked={f.status === "paused"} onChange={(on) => setF({ ...f, status: on ? "paused" : "active" })}>Pause this hall. It can&apos;t be booked, and bookings it already has stay.</Check>
    </EventDialog>
  );
}

function ItemDialog({ item, action, onClose }: { item: EventItem | null; action: EventAction; onClose: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? "", unit: item?.unit ?? "", price: show(item?.price), revenue: item?.revenue ?? ("hall" as EventItem["revenue"]), perGuest: item?.perGuest ?? false,
    owned: item?.hotelOwned ?? false, count: show(item?.ownedQuantity), active: item?.active ?? true,
  });
  async function save() {
    const a = await action.send({ action: "save_item", item: { ...(item ? { id: item.id } : {}), name: f.name, unit: f.unit, price: num(f.price), revenue: f.revenue, perGuest: f.perGuest, hotelOwned: f.owned, ownedQuantity: f.owned ? numOrNull(f.count) : null, active: f.active } });
    if (a && !a.error) onClose();
  }
  return (
    <EventDialog title={item ? `Change ${item.name}` : "Add an item"} description="A new price applies to new lines only." submit="Save the item" action={action} onSubmit={save} onClose={onClose}>
      <Field id="item-name" label="Name"><input id="item-name" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={hmsInput} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="item-price" label="Price in naira"><NumberInput id="item-price" required value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
        <Field id="item-unit" label="Sold per" optional><input id="item-unit" maxLength={30} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="chair, day, plate" className={hmsInput} /></Field>
      </div>
      <Choice label="What kind of income" value={f.revenue} onChange={(v) => setF({ ...f, revenue: v })} options={[{ value: "hall", label: "Hall and extras" }, { value: "food", label: "Food and drink" }]} />
      <Check checked={f.perGuest} onChange={(v) => setF({ ...f, perGuest: v })}>Charged for each guest</Check>
      <Check checked={f.owned} onChange={(v) => setF({ ...f, owned: v })}>The hotel owns these, and has a limited number</Check>
      {f.owned ? <Field id="item-count" label="How many the hotel owns"><NumberInput id="item-count" value={f.count} onChange={(v) => setF({ ...f, count: v })} /></Field> : null}
      <Check checked={f.active} onChange={(v) => setF({ ...f, active: v })}>In use. Untick to hide it from new bookings.</Check>
    </EventDialog>
  );
}

function PackageDialog({ pack, items, action, onClose }: { pack: EventPackage | null; items: EventItem[]; action: EventAction; onClose: () => void }) {
  const [f, setF] = useState({
    name: pack?.name ?? "", type: pack?.eventType ?? "", description: pack?.description ?? "", kind: pack?.priceKind ?? ("per_guest" as EventPackage["priceKind"]), price: show(pack?.price),
    min: show(pack?.minGuests || null), food: show(pack?.foodPercent ?? 60), hall: pack?.includesHall ?? true, active: pack?.active ?? true,
  });
  const [rows, setRows] = useState(() => (pack?.items ?? []).map((i, n) => ({ key: n, itemId: i.itemId, description: i.description, quantity: String(i.quantity), perGuest: i.perGuest })));
  const set = (key: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  async function save() {
    const a = await action.send({
      action: "save_package",
      pack: {
        ...(pack ? { id: pack.id } : {}), name: f.name, eventType: f.type || null, description: f.description, priceKind: f.kind, price: num(f.price), minGuests: num(f.min), foodPercent: num(f.food), includesHall: f.hall, active: f.active,
        items: rows.map(({ itemId, description, quantity, perGuest }) => ({ itemId, description, quantity: num(quantity), perGuest })),
      },
    });
    if (a && !a.error) onClose();
  }
  return (
    <EventDialog wide title={pack ? `Change ${pack.name}` : "Add a package"} description="Bookings already made keep the price they were given." submit="Save the package" action={action} onSubmit={save} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pack-name" label="Name"><input id="pack-name" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={hmsInput} /></Field>
        <Field id="pack-type" label="For"><select id="pack-type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} className={hmsInput}><option value="">Any event</option>{EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}</select></Field>
      </div>
      <Choice label="How it is priced" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "per_guest", label: "Per guest" }, { value: "fixed", label: "One price for the event" }]} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="pack-price" label="Price in naira"><NumberInput id="pack-price" required value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
        <Field id="pack-min" label="Fewest guests charged" optional><NumberInput id="pack-min" decimals={false} value={f.min} onChange={(v) => setF({ ...f, min: v })} /></Field>
        <Field id="pack-food" label="Share that is food (%)" hint="Splits the income in the accounts."><NumberInput id="pack-food" value={f.food} onChange={(v) => setF({ ...f, food: v })} /></Field>
      </div>
      <Check checked={f.hall} onChange={(v) => setF({ ...f, hall: v })}>The hall is included in this price</Check>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-slate-800">What is included</legend>
        {rows.map((r) => (
          <div key={r.key} className="flex flex-wrap items-end gap-2 rounded-xl bg-slate-50 p-2">
            <div className="min-w-48 flex-1">
              <label className="sr-only" htmlFor={`inc-${r.key}`}>What is included</label>
              <input id={`inc-${r.key}`} list="pack-items" required value={r.description} className={hmsInput}
                onChange={(e) => { const hit = items.find((i) => i.name === e.target.value); set(r.key, { description: e.target.value, itemId: hit?.id ?? null, ...(hit ? { perGuest: hit.perGuest } : {}) }); }} />
            </div>
            <div className="w-24"><NumberInput aria-label="How many" value={r.quantity} onChange={(v) => set(r.key, { quantity: v })} /></div>
            <div className="py-2.5"><Check checked={r.perGuest} onChange={(v) => set(r.key, { perGuest: v })}>per guest</Check></div>
            <button type="button" aria-label={`Remove ${r.description || "this line"}`} className={hmsButton.danger} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><Trash2 className="h-4 w-4" aria-hidden /></button>
          </div>
        ))}
        <datalist id="pack-items">{items.filter((i) => i.active).map((i) => <option key={i.id} value={i.name} />)}</datalist>
        <button type="button" className={hmsButton.small} onClick={() => setRows([...rows, { key: Date.now(), itemId: null, description: "", quantity: "1", perGuest: false }])}><Plus className="h-4 w-4" aria-hidden />Add something</button>
      </fieldset>
      <Field id="pack-desc" label="Notes for the customer" optional><textarea id="pack-desc" rows={2} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className={hmsInput} /></Field>
      <Check checked={f.active} onChange={(v) => setF({ ...f, active: v })}>In use. Untick to hide it from new bookings.</Check>
    </EventDialog>
  );
}

const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function RulesForm({ settings: s, action }: { settings: EventSettings; action: EventAction }) {
  const [saved, setSaved] = useState(false);
  const [f, setF] = useState({
    holdDays: show(s.holdDays), quoteValidDays: show(s.quoteValidDays), finalNumbersDays: show(s.finalNumbersDays), discount: show(s.discountLimitPercent), caution: show(s.cautionFee),
    half: show(s.halfDayHours), full: show(s.fullDayHours), holidays: s.holidays.join("\n"), terms: s.terms, vendors: s.outsideVendorsAllowed, web: s.websiteEnquiries,
    vat: show(s.charges.vatPercent), vatOn: s.charges.vatOn, service: show(s.charges.servicePercent), serviceOn: s.charges.serviceOn, levy: show(s.charges.levyPercent), levyOn: s.charges.levyOn, timing: s.charges.taxTiming,
  });
  const [weekend, setWeekend] = useState(s.weekendDays);
  const [stages, setStages] = useState(() => s.paymentStages.map((x, key) => ({ key, label: x.label, percent: show(x.percent), days: show(x.daysBefore) })));
  const [steps, setSteps] = useState(() => [...s.cancellationSteps].sort((a, b) => b.minDays - a.minDays).map((x, key) => ({ key, days: show(x.minDays), keep: show(x.keepPercent) })));
  const total = stages.reduce((n, x) => n + num(x.percent), 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const holidays = f.holidays.split(/[\s,]+/).filter(Boolean);
    const bad = holidays.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)));
    if (bad) return action.setError(`"${bad}" is not a date. Write holidays like 2027-01-01, one on each line.`);
    const a = await action.send({
      action: "save_settings",
      settings: {
        ...s, holdDays: num(f.holdDays), quoteValidDays: num(f.quoteValidDays), finalNumbersDays: num(f.finalNumbersDays), discountLimitPercent: num(f.discount), cautionFee: num(f.caution), halfDayHours: num(f.half), fullDayHours: num(f.full),
        weekendDays: weekend, holidays, terms: f.terms, outsideVendorsAllowed: f.vendors, websiteEnquiries: f.web,
        paymentStages: stages.map((x) => ({ label: x.label, percent: num(x.percent), daysBefore: numOrNull(x.days) })),
        cancellationSteps: steps.map((x) => ({ minDays: num(x.days), keepPercent: num(x.keep) })),
        charges: { vatPercent: num(f.vat), vatOn: f.vatOn, servicePercent: num(f.service), serviceOn: f.serviceOn, levyPercent: num(f.levy), levyOn: f.levyOn, taxTiming: f.timing },
      },
    });
    if (a && !a.error) setSaved(true);
  }
  const text = (key: "holdDays" | "quoteValidDays" | "finalNumbersDays" | "discount" | "caution" | "half" | "full", label: string, hint?: string) => (
    <Field id={`rule-${key}`} label={label} hint={hint}><NumberInput id={`rule-${key}`} value={f[key]} onChange={(v) => setF({ ...f, [key]: v })} /></Field>
  );
  const charge = (rate: "vat" | "service" | "levy", on: "vatOn" | "serviceOn" | "levyOn", label: string) => (
    <div className="grid grid-cols-[7rem_1fr] gap-3">
      <Field id={`rule-${rate}`} label={`${label} %`}><NumberInput id={`rule-${rate}`} value={f[rate]} onChange={(v) => setF({ ...f, [rate]: v })} /></Field>
      <Field id={`rule-${on}`} label="Charged on"><select id={`rule-${on}`} value={f[on]} onChange={(e) => setF({ ...f, [on]: e.target.value as ChargeScope })} className={hmsInput}>{CHARGE_SCOPES.map((x) => <option key={x} value={x}>{CHARGE_SCOPE_LABEL[x]}</option>)}</select></Field>
    </div>
  );

  return (
    <HmsCard id="rules" icon={Settings2} title="Rules and charges" description="These apply to new bookings. A booking keeps the terms it was made with.">
      <form onSubmit={save} className="space-y-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {text("holdDays", "Days a date is held", "Without a deposit, the hall is freed after this.")}
          {text("quoteValidDays", "Days a quote is good for")}
          {text("finalNumbersDays", "Final guest number due (days before)")}
          {text("discount", "Biggest discount without a manager (%)")}
          {text("caution", "Caution fee in naira", "Held for damage and given back. It is not income.")}
          <div className="grid grid-cols-2 gap-3">{text("half", "Half day (hours)")}{text("full", "Full day (hours)")}</div>
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold text-slate-900">When the customer pays</legend>
          <p className="text-sm text-slate-600">Leave the days empty for the part that confirms the booking.</p>
          {stages.map((x) => (
            <div key={x.key} className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1"><Field id={`st-l-${x.key}`} label="Name"><input id={`st-l-${x.key}`} required maxLength={60} value={x.label} onChange={(e) => setStages(stages.map((y) => (y.key === x.key ? { ...y, label: e.target.value } : y)))} className={hmsInput} /></Field></div>
              <div className="w-24"><Field id={`st-p-${x.key}`} label="Share %"><NumberInput id={`st-p-${x.key}`} value={x.percent} onChange={(v) => setStages(stages.map((y) => (y.key === x.key ? { ...y, percent: v } : y)))} /></Field></div>
              <div className="w-32"><Field id={`st-d-${x.key}`} label="Days before"><NumberInput id={`st-d-${x.key}`} decimals={false} value={x.days} onChange={(v) => setStages(stages.map((y) => (y.key === x.key ? { ...y, days: v } : y)))} /></Field></div>
              <button type="button" className={hmsButton.danger} aria-label={`Remove ${x.label || "this payment"}`} disabled={stages.length < 2} onClick={() => setStages(stages.filter((y) => y.key !== x.key))}><Trash2 className="h-4 w-4" aria-hidden /></button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={hmsButton.small} onClick={() => setStages([...stages, { key: Date.now(), label: "", percent: "", days: "" }])}><Plus className="h-4 w-4" aria-hidden />Add a payment</button>
            <span className={`text-sm ${total === 100 ? "text-slate-600" : "font-medium text-red-700"}`}>Adds up to {total}%{total === 100 ? "" : ". It must be 100%."}</span>
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold text-slate-900">When a customer cancels</legend>
          {steps.map((x) => (
            <div key={x.key} className="flex flex-wrap items-end gap-2">
              <div className="w-40"><Field id={`cs-d-${x.key}`} label="Days before, or more"><NumberInput id={`cs-d-${x.key}`} decimals={false} value={x.days} onChange={(v) => setSteps(steps.map((y) => (y.key === x.key ? { ...y, days: v } : y)))} /></Field></div>
              <div className="w-36"><Field id={`cs-k-${x.key}`} label="Hotel keeps %"><NumberInput id={`cs-k-${x.key}`} value={x.keep} onChange={(v) => setSteps(steps.map((y) => (y.key === x.key ? { ...y, keep: v } : y)))} /></Field></div>
              <button type="button" className={hmsButton.danger} aria-label={`Remove the step for ${x.days} days`} disabled={steps.length < 2} onClick={() => setSteps(steps.filter((y) => y.key !== x.key))}><Trash2 className="h-4 w-4" aria-hidden /></button>
            </div>
          ))}
          <button type="button" className={hmsButton.small} onClick={() => setSteps([...steps, { key: Date.now(), days: "", keep: "" }])}><Plus className="h-4 w-4" aria-hidden />Add a step</button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold text-slate-900">Tax and charges</legend>
          <div className="grid gap-4 lg:grid-cols-3">{charge("vat", "vatOn", "VAT")}{charge("service", "serviceOn", "Service charge")}{charge("levy", "levyOn", "State levy")}</div>
          <Field id="rule-timing" label="Tax is owed"><select id="rule-timing" value={f.timing} onChange={(e) => setF({ ...f, timing: e.target.value as "close" | "payment" })} className={`${hmsInput} sm:max-w-sm`}><option value="close">When the event is closed</option><option value="payment">As each payment is received</option></select></Field>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-slate-900">Days with weekend prices</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">{WEEK.map((d, i) => <Check key={d} checked={weekend.includes(i)} onChange={(on) => setWeekend(on ? [...weekend, i] : weekend.filter((x) => x !== i))}>{d}</Check>)}</div>
        </fieldset>
        <Field id="rule-hol" label="Public holidays" optional hint="One date on each line, like 2027-01-01."><textarea id="rule-hol" rows={4} value={f.holidays} onChange={(e) => setF({ ...f, holidays: e.target.value })} className={`${hmsInput} sm:max-w-sm`} /></Field>
        <Field id="rule-terms" label="Terms printed on quotes" optional><textarea id="rule-terms" rows={5} maxLength={8000} value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} className={hmsInput} /></Field>
        <Check checked={f.vendors} onChange={(v) => setF({ ...f, vendors: v })}>Customers may bring their own caterer, DJ or decorator</Check>
        <Check checked={f.web} onChange={(v) => setF({ ...f, web: v })}>Show the halls on the hotel&apos;s website and take enquiries there</Check>
        <SaveBar action={action} saved={saved} />
      </form>
    </HmsCard>
  );
}

function SaveBar({ action, saved }: { action: EventAction; saved: boolean }) {
  return (
    <div className="space-y-3">
      <HmsAlert message={action.error} />
      <div className="flex items-center gap-3"><button type="submit" className={hmsButton.primary} disabled={action.busy}>{action.busy ? "Saving…" : "Save"}</button><HmsStatus message={saved && !action.busy && !action.error ? "Saved." : ""} /></div>
    </div>
  );
}

function TasksForm({ settings, action }: { settings: EventSettings; action: EventAction }) {
  const [type, setType] = useState("other");
  const [saved, setSaved] = useState(false);
  const [lists, setLists] = useState<Record<string, TaskTemplate[]>>(settings.taskLists);
  const own = lists[type];
  const rows = own ?? (lists.other?.length ? lists.other : DEFAULT_TASKS);
  const put = (next: TaskTemplate[]) => { setSaved(false); setLists({ ...lists, [type]: next }); };
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const a = await action.send({ action: "save_settings", settings: { ...settings, taskLists: lists } });
    if (a && !a.error) setSaved(true);
  }
  return (
    <HmsCard id="tasks" icon={ListChecks} meaning="team" title="Task lists" description="When an event is confirmed, each department gets these jobs with a time to finish.">
      <form onSubmit={save} className="space-y-4">
        <Field id="task-type" label="Task list for">
          <select id="task-type" value={type} onChange={(e) => setType(e.target.value)} className={`${hmsInput} sm:max-w-xs`}>
            <option value="other">Every event without its own list</option>
            {EVENT_TYPES.filter((t) => t !== "other").map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}
          </select>
        </Field>
        {!own && type !== "other" ? <p className="text-sm text-slate-600">Using the general list. Change anything below to give this type its own.</p> : null}
        <ul className="space-y-2">
          {rows.map((t, i) => (
            <li key={i} className="flex flex-wrap items-end gap-2 rounded-xl bg-slate-50 p-2">
              <div className="w-48"><Field id={`tk-d-${i}`} label="Department"><select id={`tk-d-${i}`} value={t.department} onChange={(e) => put(rows.map((r, n) => (n === i ? { ...r, department: e.target.value as EventDepartment } : r)))} className={hmsInput}>{EVENT_DEPARTMENTS.map((d) => <option key={d} value={d}>{EVENT_DEPARTMENT_LABEL[d]}</option>)}</select></Field></div>
              <div className="min-w-48 flex-1"><Field id={`tk-t-${i}`} label="Task"><input id={`tk-t-${i}`} required maxLength={200} value={t.title} onChange={(e) => put(rows.map((r, n) => (n === i ? { ...r, title: e.target.value } : r)))} className={hmsInput} /></Field></div>
              <div className="w-44"><Field id={`tk-h-${i}`} label="Hours before the start"><input id={`tk-h-${i}`} type="number" step="1" min={-720} max={8760} value={t.hoursBefore} onChange={(e) => put(rows.map((r, n) => (n === i ? { ...r, hoursBefore: Number(e.target.value) } : r)))} className={hmsInput} /></Field></div>
              <button type="button" className={hmsButton.danger} aria-label={`Remove ${t.title || "this task"}`} onClick={() => put(rows.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4" aria-hidden /></button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-slate-600">For a job after the event starts, use a minus number, for example -6.</p>
        <button type="button" className={hmsButton.small} onClick={() => put([...rows, { department: "events", title: "", hoursBefore: 24 }])}><Plus className="h-4 w-4" aria-hidden />Add a task</button>
        <SaveBar action={action} saved={saved} />
      </form>
    </HmsCard>
  );
}
