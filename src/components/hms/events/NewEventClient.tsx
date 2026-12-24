"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsCard, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import type { EventPackage, Hall } from "@/lib/hms/events/spaces";
import { EVENT_TYPES, EVENT_TYPE_LABEL, nairaEvent } from "@/lib/hms/events/shared";
import { Field, NumberInput, num, useEventAction } from "./kit";
import { SessionsEditor, firstRow, rowsReady, toSessions, type SessionCheck, type SessionRow } from "./SessionsEditor";

export type CustomerPick = { id: string; name: string; phone: string; email: string };

export function NewEventClient({ slug, halls, packages, customers, timeZone, holdDays, start }: { slug: string; halls: Hall[]; packages: EventPackage[]; customers: CustomerPick[]; timeZone: string; holdDays: number; start: { hallId?: string; date?: string } }) {
  const router = useRouter();
  const action = useEventAction("/api/hotel/events", slug);
  const [f, setF] = useState({ title: "", eventType: "wedding", customerId: "", customerName: "", company: "", phone: "", email: "", notes: "", guests: "", packageId: "" });
  const [rows, setRows] = useState<SessionRow[]>(() => [firstRow(halls, start)]);
  const [check, setCheck] = useState<SessionCheck | null>(null);
  const [dates, setDates] = useState<"hold" | "none">("hold");
  const [undecided, setUndecided] = useState(false);
  /** Stays on while the new page opens, so a second click cannot book twice. */
  const [saved, setSaved] = useState(false);
  const pack = packages.find((p) => p.id === f.packageId);
  const taken = !undecided && Boolean(check?.clashes.length);
  const text = (key: "title" | "customerName" | "company" | "phone" | "email", label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field id={`new-${key}`} label={label} optional={!props.required}><input id={`new-${key}`} maxLength={key === "phone" ? 40 : 120} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} className={hmsInput} {...props} /></Field>
  );

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const a = await action.send(
      { ...f, customerId: f.customerId || null, packageId: f.packageId || null, guests: num(f.guests), sessions: undecided ? [] : toSessions(rows, timeZone), dates: undecided ? "none" : taken ? "wait" : dates },
      { refresh: false },
    );
    if (!a || a.error) return;
    setSaved(true);
    router.push(`/hms/${slug}/events/${String(a.id)}`);
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <HmsCard id="who" meaning="guests" title="Who and what">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {text("title", "Name of the event", { required: true, placeholder: "Ada and Emeka's wedding" })}
          <Field id="new-type" label="Type"><select id="new-type" value={f.eventType} onChange={(e) => { const eventType = e.target.value; setF({ ...f, eventType, packageId: pack?.eventType && pack.eventType !== eventType ? "" : f.packageId }); }} className={hmsInput}>{EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}</select></Field>
          <Field id="new-guests" label="How many guests"><NumberInput id="new-guests" required decimals={false} value={f.guests} onChange={(v) => setF({ ...f, guests: v })} /></Field>
          {text("customerName", "Customer's name", { required: true, autoComplete: "off" })}
          {text("phone", "Phone", { type: "tel" })}
          {text("email", "Email", { type: "email" })}
          {text("company", "Company or group")}
          {customers.length ? (
            <Field id="new-account" label="Customer account" optional hint="For companies that pay later.">
              <select id="new-account" value={f.customerId} className={hmsInput} onChange={(e) => { const c = customers.find((x) => x.id === e.target.value); setF({ ...f, customerId: e.target.value, ...(c ? { customerName: f.customerName || c.name, phone: f.phone || c.phone, email: f.email || c.email } : {}) }); }}>
                <option value="">None</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          ) : null}
          <Field id="new-pack" label="Package" optional>
            <select id="new-pack" value={f.packageId} onChange={(e) => setF({ ...f, packageId: e.target.value })} className={hmsInput}>
              <option value="">No package, price each thing</option>
              {packages.filter((p) => p.active && (!p.eventType || p.eventType === f.eventType)).map((p) => <option key={p.id} value={p.id}>{p.name}, {nairaEvent(p.price)}{p.priceKind === "per_guest" ? " per guest" : ""}</option>)}
            </select>
          </Field>
        </div>
        <div className="mt-4"><Field id="new-notes" label="Notes for the team" optional><textarea id="new-notes" rows={2} maxLength={4000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} className={hmsInput} /></Field></div>
      </HmsCard>

      <HmsCard id="when" meaning="rooms" title="Where and when">
        <label className="mb-4 flex items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="h-4 w-4" checked={undecided} onChange={(e) => setUndecided(e.target.checked)} />The customer has not picked a date yet</label>
        {undecided ? null : <SessionsEditor slug={slug} halls={halls} rows={rows} onChange={setRows} timeZone={timeZone} guests={num(f.guests)} onCheck={setCheck} prices={!pack?.includesHall} />}
        {!undecided && pack?.includesHall ? <p className="mt-3 text-sm text-slate-700">The hall is part of {pack.name}, so it is not charged on its own.</p> : null}
        {undecided || taken ? null : (
          <fieldset className="mt-5 space-y-2 text-sm text-slate-800">
            <legend className="mb-1 font-medium">Keep the date for them?</legend>
            <label className="flex items-center gap-2"><input type="radio" name="dates" checked={dates === "hold"} onChange={() => setDates("hold")} />Hold it for {holdDays} {holdDays === 1 ? "day" : "days"} while they pay the deposit</label>
            <label className="flex items-center gap-2"><input type="radio" name="dates" checked={dates === "none"} onChange={() => setDates("none")} />Only asking. Leave the date open to others</label>
          </fieldset>
        )}
        {taken ? <p className="mt-4 text-sm text-slate-700">Save it anyway and they go on the waiting list. You are told if the date is freed.</p> : null}
      </HmsCard>

      <HmsAlert message={action.error} />
      <button type="submit" className={hmsButton.primary} disabled={action.busy || saved || (!undecided && !rowsReady(rows))}>{action.busy || saved ? "Saving…" : taken ? "Save and put on the waiting list" : "Save the booking"}</button>
    </form>
  );
}
