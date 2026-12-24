"use client";

import { useState } from "react";
import { toastSuccess } from "@/lib/app-toast";
import { HmsCard, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { SignaturePad } from "@/components/hms/SignaturePad";
import type { EventView } from "@/lib/hms/events/view";
import { canChangeBill, formatDay, isLiveStage, isOpenStage, lineAmount, lineQuantity, nairaEvent } from "@/lib/hms/events/shared";
import { Check, Choice, EventDialog, Field, NumberInput, num, numOrNull, show, useEventAction } from "./kit";

type Line = EventView["event"]["lines"][number];
type Open = null | { kind: "extra" } | { kind: "time" } | { kind: "discount" } | { kind: "package" } | { kind: "stages" } | { kind: "change"; line: Line } | { kind: "remove"; line: Line } | { kind: "accept"; quoteId: string };
type Props = { slug: string; view: EventView };

/** The bill as it stands: what is on it, the charges, and when each part is due. */
export function EventBill({ slug, view }: Props) {
  const { event: e, money: m, can } = view;
  const [open, setOpen] = useState<Open>(null);
  const edit = can.edit && canChangeBill(e.stage);
  const t = m.totals;
  const lines = e.lines.filter((l) => l.kind !== "discount");
  const sums: [string, number][] = [["Discount", -t.discount], ["Service charge", t.service], ["State levy", t.levy], ["VAT", t.vat]];
  return (
    <>
      <HmsCard id="bill" meaning="money" title="Bill" description={`For ${m.guests.toLocaleString("en-NG")} guests.`} actions={<a className={hmsButton.small} href={`/hms-print/${slug}/event/${e.id}?doc=bill`} target="_blank" rel="noreferrer">Print the bill</a>}>
        {lines.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-slate-600"><th className="py-2 pr-3 font-medium">Item</th><th className="py-2 pr-3 text-right font-medium">Quantity</th><th className="py-2 pr-3 text-right font-medium">Price</th><th className="py-2 pr-3 text-right font-medium">Amount</th>{edit ? <th className="py-2"><span className="sr-only">Actions</span></th> : null}</tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-3 text-slate-900">{l.description}{l.priceNote ? <span className="block text-xs text-slate-600">{l.priceNote}</span> : null}{l.addedOnDay && l.approvedName ? <span className="block text-xs text-slate-600">Asked for by {l.approvedName}</span> : null}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{lineQuantity(l, m.guests).toLocaleString("en-NG")} <span className="text-slate-600">{l.unit}</span></td>
                    <td className="py-2 pr-3 text-right tabular-nums">{l.kind === "included" ? "Included" : nairaEvent(l.unitPrice)}</td>
                    <td className="py-2 pr-3 text-right font-medium tabular-nums">{l.kind === "included" ? "" : nairaEvent(lineAmount(l, m.guests))}</td>
                    {edit ? <td className="whitespace-nowrap py-1 text-right">{l.kind !== "damage" ? <button type="button" className={hmsButton.quiet} aria-label={`Change ${l.description}`} onClick={() => setOpen({ kind: "change", line: l })}>Change</button> : null}{l.kind !== "hall" ? <button type="button" className={hmsButton.quiet} aria-label={`Remove ${l.description}`} onClick={() => setOpen({ kind: "remove", line: l })}>Remove</button> : null}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-slate-600">Nothing on the bill yet. Add a hall, a package or an extra.</p>}
        <dl className="ml-auto mt-4 max-w-sm space-y-1 text-sm">
          {sums.filter(([, n]) => n !== 0).map(([label, n]) => <div key={label} className="flex justify-between gap-4"><dt className="text-slate-600">{label}</dt><dd className="tabular-nums">{nairaEvent(n)}</dd></div>)}
          <div className="flex justify-between gap-4 border-t border-slate-200 pt-2 text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{nairaEvent(t.total)}</dd></div>
        </dl>
        {edit ? (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "extra" })}>Add an extra</button>
            {e.stage === "in_progress" || e.stage === "finished" ? <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "time" })}>Add extra time</button> : null}
            {isOpenStage(e.stage) || e.stage === "confirmed" ? <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "package" })}>{lines.some((l) => l.kind === "package") ? "Change the package" : "Choose a package"}</button> : null}
            <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "discount" })}>{t.discount ? "Change the discount" : "Give a discount"}</button>
          </div>
        ) : null}
      </HmsCard>

      <HmsCard id="stages" meaning="money" title="When it is paid" actions={edit ? <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "stages" })}>Change</button> : null}>
        <ul className="divide-y divide-slate-100 text-sm">
          {m.stages.map((s, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="text-slate-900">{s.label} ({s.percent}%){s.dueOn ? <span className="text-slate-600">, by {formatDay(s.dueOn)}</span> : null}</span>
              <span className="flex items-center gap-3"><span className="tabular-nums">{nairaEvent(s.amount)}{s.left > 0 && s.paid > 0 ? `, ${nairaEvent(s.left)} left` : ""}</span><HmsPill tone={s.state === "paid" ? "green" : s.state === "late" ? "red" : s.state === "due" ? "amber" : "slate"}>{{ paid: "Paid", late: "Late", due: "Due", later: "Later" }[s.state]}</HmsPill></span>
            </li>
          ))}
        </ul>
      </HmsCard>

      <Quotes slug={slug} view={view} onAccept={(quoteId) => setOpen({ kind: "accept", quoteId })} />
      {open ? <BillDialog key={open.kind} slug={slug} view={view} open={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

const QUOTE_STATE = { accepted: ["green", "Accepted"], open: ["blue", "Waiting for an answer"], expired: ["amber", "Out of date"], changed: ["amber", "The booking has changed since"], replaced: ["slate", "Replaced"], declined: ["red", "Declined"] } as const;

function Quotes({ slug, view, onAccept }: Props & { onAccept: (id: string) => void }) {
  const { event: e, quotes, can } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const edit = can.edit && (isOpenStage(e.stage) || e.stage === "confirmed");
  const newest = quotes[0];
  async function copy(quoteId: string) {
    const a = await action.send({ action: "quote_link", quoteId }, { refresh: false });
    if (!a || a.error) return;
    try {
      await navigator.clipboard.writeText(String(a.link));
      toastSuccess("Link copied", "Paste it into a message to the customer.");
    } catch {
      window.prompt("Copy this link", String(a.link));
    }
  }
  return (
    <HmsCard id="quotes" meaning="money" title="Quotes" description="The customer agrees to one version. Any change after that needs a new one."
      actions={edit ? <button type="button" className={hmsButton.small} disabled={action.busy || (newest && (newest.state === "open" || newest.state === "accepted"))} onClick={async () => { const a = await action.send({ action: "send_quote" }); if (a && !a.error) toastSuccess(`Quote version ${a.version} is ready`, "Print it, email it or copy its link."); }}>{quotes.length ? "Make a new version" : "Make a quote"}</button> : null}>
      {action.error ? <p role="alert" className="mb-3 text-sm font-medium text-red-700">{action.error}</p> : null}
      {quotes.length ? (
        <ul className="divide-y divide-slate-100 text-sm">
          {quotes.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <p className="font-medium text-slate-900">Version {q.version}, {nairaEvent(q.total)}</p>
                <p className="text-slate-600">{q.acceptedAt ? `Accepted by ${q.acceptedName}${q.acceptedHow === "online" ? " online" : ""}` : `Good until ${formatDay(q.validUntil)}`}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <HmsPill tone={QUOTE_STATE[q.state][0]}>{QUOTE_STATE[q.state][1]}</HmsPill>
                <a className={hmsButton.quiet} href={`/hms-print/${slug}/event/${e.id}?doc=quote&quote=${q.id}`} target="_blank" rel="noreferrer">Print</a>
                {q.state === "open" && can.edit ? (
                  <>
                    <button type="button" className={hmsButton.quiet} disabled={action.busy} onClick={() => void copy(q.id)}>Copy link</button>
                    {e.email ? <button type="button" className={hmsButton.quiet} disabled={action.busy} onClick={async () => { const a = await action.send({ action: "email_quote", quoteId: q.id }); if (a && !a.error) toastSuccess("Quote emailed", `Sent to ${e.email}.`); }}>Email it</button> : null}
                    <button type="button" className={hmsButton.quiet} disabled={action.busy} onClick={() => void action.send({ action: "decline_quote", quoteId: q.id })}>They declined</button>
                    <button type="button" className={hmsButton.small} onClick={() => onAccept(q.id)}>They accepted</button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-slate-600">No quote yet.</p>}
    </HmsCard>
  );
}

function BillDialog({ slug, view, open, onClose }: Props & { open: NonNullable<Open>; onClose: () => void }) {
  const { event: e, items, packages } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}`, slug);
  const started = e.stage === "in_progress" || e.stage === "finished";
  const line = open.kind === "change" || open.kind === "remove" ? open.line : null;
  const old = e.lines.find((l) => l.kind === "discount");
  const [f, setF] = useState({
    itemId: "", description: line?.description ?? "", unit: "", quantity: line ? show(line.quantity) : "1", price: line ? show(line.unitPrice) : old && open.kind === "discount" ? show(old.unitPrice) : "", perGuest: false, revenue: "hall" as "hall" | "food",
    name: open.kind === "accept" ? e.customerName : "", sessionId: e.sessions[0]?.id ?? "", hours: "1", reason: open.kind === "discount" ? (old?.description.replace(/^Discount: /, "") ?? "") : "", packageId: "",
  });
  const [signature, setSignature] = useState<string | null>(null);
  const [stages, setStages] = useState(() => e.stages.map((s) => ({ label: s.label, percent: show(s.percent), days: s.dueOn && e.startsAt ? show(Math.max(0, Math.round((Date.parse(e.startsAt) - Date.parse(`${s.dueOn}T00:00:00Z`)) / 86_400_000))) : "" })));
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const run = async (body: object) => {
    const a = await action.send(body);
    if (a && !a.error) onClose();
  };
  const common = { action, onClose };
  const name = <Field id="b-name" label="Organiser who asked for it"><input id="b-name" required maxLength={120} value={f.name} onChange={(x) => set({ name: x.target.value })} className={hmsInput} /></Field>;

  if (open.kind === "extra") {
    const item = items.find((i) => i.id === f.itemId);
    return (
      <EventDialog {...common} title="Add an extra" submit="Add to the bill" onSubmit={(pin) => void run({ action: "extra", itemId: f.itemId || null, description: f.description, unit: f.unit, quantity: num(f.quantity), perGuest: f.perGuest, unitPrice: num(f.price), revenue: f.revenue, approvedName: f.name, signature, pin })}>
        <Field id="b-item" label="What">
          <select id="b-item" value={f.itemId} className={hmsInput} onChange={(x) => { const i = items.find((y) => y.id === x.target.value); set({ itemId: x.target.value, price: i ? show(i.price) : "", perGuest: i?.perGuest ?? false }); }}>
            <option value="">Something not on the price list</option>
            {items.filter((i) => i.active).map((i) => <option key={i.id} value={i.id}>{i.name}, {nairaEvent(i.price)}</option>)}
          </select>
        </Field>
        {item ? null : (
          <>
            <Field id="b-desc" label="Description"><input id="b-desc" required maxLength={200} value={f.description} onChange={(x) => set({ description: x.target.value })} className={hmsInput} /></Field>
            <Choice label="Counts as" value={f.revenue} onChange={(revenue) => set({ revenue })} options={[{ value: "hall", label: "Hall and hire" }, { value: "food", label: "Food and drinks" }]} />
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="b-qty" label={f.perGuest ? "How many for each guest" : "Quantity"}><NumberInput id="b-qty" required value={f.quantity} onChange={(quantity) => set({ quantity })} /></Field>
          <Field id="b-price" label="Price each"><NumberInput id="b-price" required value={f.price} onChange={(price) => set({ price })} /></Field>
        </div>
        <Check checked={f.perGuest} onChange={(perGuest) => set({ perGuest })}>Charge it for every guest</Check>
        {started ? <>{name}<SignaturePad label="Organiser's signature" onChange={setSignature} /></> : null}
      </EventDialog>
    );
  }
  if (open.kind === "time")
    return (
      <EventDialog {...common} title="Add extra time" description="The hall stays theirs for longer, if nobody else has it." submit="Add the time" onSubmit={(pin) => void run({ action: "extra_time", sessionId: f.sessionId, hours: num(f.hours), pricePerHour: numOrNull(f.price), approvedName: f.name, signature, pin })}>
        <Field id="b-ses" label="Hall"><select id="b-ses" value={f.sessionId} onChange={(x) => set({ sessionId: x.target.value })} className={hmsInput}>{e.sessions.map((s) => <option key={s.id} value={s.id}>{s.hallName}{s.title ? `, ${s.title}` : ""}</option>)}</select></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="b-hours" label="Extra hours"><NumberInput id="b-hours" required value={f.hours} onChange={(hours) => set({ hours })} /></Field>
          <Field id="b-hprice" label="Price for one hour" optional hint="Leave empty for the hall's own price."><NumberInput id="b-hprice" value={f.price} onChange={(price) => set({ price })} /></Field>
        </div>
        {name}
        <SignaturePad label="Organiser's signature" onChange={setSignature} />
      </EventDialog>
    );
  if (open.kind === "discount")
    return (
      <EventDialog {...common} title="Discount" description="A large discount needs a manager's PIN. Set it to 0 to remove it." submit="Save" onSubmit={(pin) => void run({ action: "discount", amount: num(f.price), reason: f.reason, pin })}>
        <Field id="b-amount" label="Amount off"><NumberInput id="b-amount" required value={f.price} onChange={(price) => set({ price })} /></Field>
        <Field id="b-why" label="Reason"><input id="b-why" required={num(f.price) > 0} maxLength={300} value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput} /></Field>
      </EventDialog>
    );
  if (open.kind === "package") {
    const p = packages.find((x) => x.id === f.packageId);
    return (
      <EventDialog {...common} title="Choose a package" description="It takes the place of the package on the bill now. Extras stay." submit="Use this package" disabled={!p} onSubmit={() => void run({ action: "package", packageId: f.packageId })}>
        <Field id="b-pack" label="Package"><select id="b-pack" required value={f.packageId} onChange={(x) => set({ packageId: x.target.value })} className={hmsInput}><option value="">Choose</option>{packages.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}, {nairaEvent(x.price)}{x.priceKind === "per_guest" ? " per guest" : ""}</option>)}</select></Field>
        {p ? <div className="text-sm text-slate-700"><p>{p.description}</p>{p.minGuests > 1 ? <p>Charged for at least {p.minGuests} guests.</p> : null}<ul className="mt-1 list-disc pl-5">{p.includesHall ? <li>The hall</li> : null}{p.items.map((i, n) => <li key={n}>{i.description}</li>)}</ul></div> : null}
      </EventDialog>
    );
  }
  if (open.kind === "stages") {
    const sum = stages.reduce((n, s) => n + num(s.percent), 0);
    return (
      <EventDialog {...common} wide title="When it is paid" description="The first payment confirms the date." submit="Save" disabled={sum !== 100} onSubmit={() => void run({ action: "payment_stages", stages: stages.map((s) => ({ label: s.label, percent: num(s.percent), daysBefore: numOrNull(s.days) })) })}>
        {stages.map((s, i) => {
          const change = (patch: Partial<typeof s>) => setStages(stages.map((x, n) => (n === i ? { ...x, ...patch } : x)));
          return (
            <div key={i} className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
              <Field id={`st-l${i}`} label="Name"><input id={`st-l${i}`} required maxLength={60} value={s.label} onChange={(x) => change({ label: x.target.value })} className={hmsInput} /></Field>
              <Field id={`st-p${i}`} label="Percent"><NumberInput id={`st-p${i}`} required value={s.percent} onChange={(percent) => change({ percent })} /></Field>
              <Field id={`st-d${i}`} label="Days before"><NumberInput id={`st-d${i}`} decimals={false} placeholder="Now" value={s.days} onChange={(days) => change({ days })} /></Field>
              <button type="button" className={hmsButton.quiet} disabled={stages.length === 1} aria-label={`Remove ${s.label}`} onClick={() => setStages(stages.filter((_, n) => n !== i))}>Remove</button>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-3"><button type="button" className={hmsButton.small} onClick={() => setStages([...stages, { label: "", percent: "", days: "" }])}>Add a payment</button><p className={`text-sm ${sum === 100 ? "text-slate-600" : "font-medium text-red-700"}`}>{sum}% of 100%</p></div>
      </EventDialog>
    );
  }
  if (open.kind === "accept")
    return (
      <EventDialog {...common} title="The customer accepted" description="Record who agreed. A signature is best, but you can keep a signed paper copy instead." submit="Record it" onSubmit={() => void run({ action: "accept_quote", quoteId: open.quoteId, name: f.name, signature })}>
        <Field id="b-acc" label="Name of the person"><input id="b-acc" required maxLength={120} value={f.name} onChange={(x) => set({ name: x.target.value })} className={hmsInput} /></Field>
        <SignaturePad label="Signature" onChange={setSignature} />
      </EventDialog>
    );
  if (open.kind === "remove")
    return (
      <EventDialog {...common} danger title={`Remove ${open.line.description}?`} description={open.line.kind === "package" ? "Everything the package includes is removed too." : "It comes off the bill."} submit="Remove it" onSubmit={(pin) => void run({ action: "remove_line", lineId: open.line.id, reason: f.reason, pin })}>
        <Field id="b-rr" label="Reason" optional={!isLiveStage(e.stage)}><input id="b-rr" required={isLiveStage(e.stage)} maxLength={300} value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput} /></Field>
      </EventDialog>
    );
  return (
    <EventDialog {...common} title={`Change ${open.line.description}`} submit="Save" onSubmit={(pin) => void run({ action: "change_line", lineId: open.line.id, description: f.description, quantity: num(f.quantity), unitPrice: num(f.price), pin })}>
      <Field id="b-cd" label="Description"><input id="b-cd" required maxLength={200} value={f.description} onChange={(x) => set({ description: x.target.value })} className={hmsInput} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {open.line.kind === "hall" ? null : <Field id="b-cq" label={open.line.perGuest ? "How many for each guest" : "Quantity"}><NumberInput id="b-cq" required value={f.quantity} onChange={(quantity) => set({ quantity })} /></Field>}
        {open.line.kind === "included" ? null : <Field id="b-cp" label="Price"><NumberInput id="b-cp" required value={f.price} onChange={(price) => set({ price })} /></Field>}
      </div>
    </EventDialog>
  );
}
