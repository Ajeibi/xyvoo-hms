"use client";

import { useState } from "react";
import Link from "next/link";
import { toastSuccess } from "@/lib/app-toast";
import { HmsCard, HmsPill, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { PaymentConfirmationWait } from "@/components/hms/frontdesk/PaymentConfirmationWait";
import type { ConfirmationStatus } from "@/lib/hms/payment-confirmation-shared";
import type { EventView } from "@/lib/hms/events/view";
import { formatMoment, isLiveStage, isOpenStage, nairaEvent, receiptCode, settleFee } from "@/lib/hms/events/shared";
import { Choice, EventDialog, EventPhotos, Field, NumberInput, num, numOrNull, show, useEventAction } from "./kit";

type Payment = EventView["event"]["payments"][number];
type Open = null | { kind: "pay" } | { kind: "refund" } | { kind: "reverse"; payment: Payment } | { kind: "inspect" } | { kind: "damage" } | { kind: "cancel" } | { kind: "close" } | { kind: "reopen" } | { kind: "cost" };
type Method = "cash" | "pos" | "transfer";
type Props = { slug: string; view: EventView };

const METHOD: Record<string, string> = { cash: "Cash", pos: "POS", transfer: "Transfer" };
const METHODS = (["cash", "pos", "transfer"] as Method[]).map((value) => ({ value, label: METHOD[value]! }));
const COST_LABEL = { food: "Food", stock: "Other stock", staff: "Extra staff", diesel: "Diesel", hired: "Hired items", repair: "Repairs", other: "Other" } as const;

const what = (p: Payment) => (p.kind === "caution" ? (p.direction === "in" ? "Caution fee taken" : p.direction === "out" ? "Caution fee returned" : "Caution fee kept") : p.direction === "in" ? "Payment" : "Refund");

/** Money taken and given back, the hall check, and ending the booking. */
export function EventMoneyPanel({ slug, view }: Props) {
  const { event: e, money: m, can } = view;
  const [open, setOpen] = useState<Open>(null);
  const takes = isOpenStage(e.stage) || isLiveStage(e.stage) || (e.stage === "cancelled" && m.owed > 0 && !e.invoiceId);
  const gives = view.refundable.bill > 0 || view.refundable.caution > 0;
  const tiles: [string, number][] = [["Total", m.total], ["Paid", m.paid], ["Left to pay", m.owed], ["Caution fee held", m.cautionHeld]];
  return (
    <>
      <HmsCard id="payments" meaning="money" title="Payments" actions={<a className={hmsButton.small} href={`/hms-print/${slug}/event/${e.id}?doc=statement`} target="_blank" rel="noreferrer">Print the statement</a>}>
        <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {tiles.map(([label, n]) => <div key={label} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-slate-600">{label}</dt><dd className="mt-0.5 font-semibold tabular-nums text-slate-900">{nairaEvent(n)}</dd></div>)}
        </dl>
        {e.terms.cautionFee > m.cautionIn && isLiveStage(e.stage) ? <p className="mb-3 text-sm text-amber-900">The caution fee for this event is {nairaEvent(e.terms.cautionFee)}. {nairaEvent(e.terms.cautionFee - m.cautionIn)} is still to come. It is not part of the bill.</p> : null}
        {takes && !view.shiftOpen ? <div className="mb-3"><HmsWarning title="Open your shift before you take or give back money"><Link className="font-medium underline" href={`/hms/${slug}/events/shift`}>Go to My shift</Link></HmsWarning></div> : null}
        <div className="mb-4 flex flex-wrap gap-2">
          {takes ? <button type="button" className={hmsButton.primary} disabled={!view.shiftOpen} onClick={() => setOpen({ kind: "pay" })}>Record a payment</button> : null}
          {gives ? <button type="button" className={hmsButton.secondary} disabled={!view.shiftOpen} onClick={() => setOpen({ kind: "refund" })}>Give money back</button> : null}
        </div>
        {e.payments.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {[...e.payments].reverse().map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className={`font-medium ${p.status === "recorded" ? "text-slate-900" : "text-slate-500 line-through"}`}>{what(p)}{p.method ? `, ${METHOD[p.method] ?? p.method}` : ""}{p.receiptNumber ? ` · ${receiptCode(p.receiptNumber)}` : ""}</p>
                  <p className="text-slate-600">{formatMoment(p.recordedAt, view.timeZone)}{p.recordedByName ? `, ${p.recordedByName}` : ""}{p.reference ? `, ref ${p.reference}` : ""}{p.reason ? `. ${p.reason}` : ""}</p>
                </div>
                <div className="flex items-center gap-2">
                  {p.status !== "recorded" ? <HmsPill tone="red">{p.status === "rejected" ? "Not received" : "Reversed"}</HmsPill> : null}
                  <span className="font-semibold tabular-nums">{p.direction === "out" ? "−" : ""}{nairaEvent(p.amount)}</span>
                  {p.direction !== "kept" ? <a className={hmsButton.quiet} href={`/hms-print/${slug}/event/${e.id}?doc=receipt&payment=${p.id}`} target="_blank" rel="noreferrer">Print</a> : null}
                  {can.settle && p.status === "recorded" && e.stage !== "closed" && e.stage !== "cancelled" ? <button type="button" className={hmsButton.quiet} onClick={() => setOpen({ kind: "reverse", payment: p })}>Reverse</button> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">No money taken yet.</p>}
      </HmsCard>

      {isLiveStage(e.stage) || e.inspection ? (
        <HmsCard id="inspection" meaning="rooms" title="Hall check" description="Take photos before the guests arrive and after they leave. Damage comes out of the caution fee first."
          actions={can.settle && isLiveStage(e.stage) ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "inspect" })}>{e.inspection ? "Update the check" : "Record the check"}</button>
              {e.stage !== "confirmed" ? <button type="button" className={hmsButton.small} onClick={() => setOpen({ kind: "damage" })}>Charge for damage</button> : null}
            </div>
          ) : null}>
          {e.inspection ? (
            <div className="space-y-2 text-sm">
              <p className="flex flex-wrap items-center gap-2"><HmsPill tone={e.inspection.state === "good" ? "green" : "red"}>{e.inspection.state === "good" ? "In good order" : "Damaged"}</HmsPill><span className="text-slate-600">{e.inspection.byName}, {formatMoment(e.inspection.at, view.timeZone)}</span></p>
              {e.inspection.note ? <p className="text-slate-800">{e.inspection.note}</p> : null}
              {(["before", "after"] as const).map((k) => e.inspection![k].length ? <div key={k}><p className="mb-1 text-xs font-medium text-slate-600">{k === "before" ? "Before" : "After"}</p><div className="flex flex-wrap gap-2">{e.inspection![k].map((src, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <a key={src} href={src} target="_blank" rel="noreferrer"><img src={src} alt={`Hall ${k} the event, photo ${i + 1}`} className="h-20 w-20 rounded-lg object-cover" /></a>
              ))}</div></div> : null)}
            </div>
          ) : <p className="text-sm text-slate-600">Not checked yet.</p>}
        </HmsCard>
      ) : null}

      {can.settle && (isLiveStage(e.stage) || e.stage === "closed") ? <Costs slug={slug} view={view} onAdd={() => setOpen({ kind: "cost" })} /> : null}

      {can.settle && e.stage === "finished" ? (
        <HmsCard id="close" meaning="money" title="Close the event">
          {view.closeProblems.length ? <><p className="mb-2 text-sm text-slate-700">Before you close it:</p><ul className="list-disc space-y-1 pl-5 text-sm text-slate-900">{view.closeProblems.map((p) => <li key={p}>{p}</li>)}</ul></> : <p className="text-sm text-slate-700">{m.owed > 0 ? `${nairaEvent(m.owed)} is still owed. Take the payment first, or close it with an invoice and a manager's approval.` : "Everything is settled. Closing locks the bill and puts the income in the accounts."}</p>}
          <button type="button" className={`${hmsButton.primary} mt-4`} disabled={view.closeProblems.length > 0} onClick={() => setOpen({ kind: "close" })}>Close the event</button>
        </HmsCard>
      ) : null}
      {can.settle && e.stage === "closed" ? <button type="button" className={hmsButton.secondary} onClick={() => setOpen({ kind: "reopen" })}>Open it again to correct it</button> : null}
      {can.settle && e.stage === "confirmed" ? <button type="button" className={hmsButton.danger} onClick={() => setOpen({ kind: "cancel" })}>Cancel the event</button> : null}

      {open?.kind === "pay" ? <PayDialog slug={slug} view={view} onClose={() => setOpen(null)} /> : open ? <MoneyDialog key={open.kind} slug={slug} view={view} open={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function Costs({ slug, view, onAdd }: Props & { onAdd: () => void }) {
  const { event: e } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}/money`, slug);
  return (
    <HmsCard id="costs" meaning="money" title="What it cost the hotel" description="Stock issued to this event is counted by itself. Type the rest. The customer never sees this." actions={<button type="button" className={hmsButton.small} onClick={onAdd}>Add a cost</button>}>
      {action.error ? <p role="alert" className="mb-2 text-sm text-red-700">{action.error}</p> : null}
      {e.costs.length ? (
        <ul className="divide-y divide-slate-100 text-sm">
          {e.costs.map((c) => <li key={c.id} className="flex items-center justify-between gap-3 py-2"><span>{c.description} <span className="text-slate-600">({COST_LABEL[c.kind as keyof typeof COST_LABEL] ?? c.kind})</span></span><span className="flex items-center gap-2"><span className="tabular-nums">{nairaEvent(c.amount)}</span><button type="button" className={hmsButton.quiet} disabled={action.busy} aria-label={`Remove ${c.description}`} onClick={() => void action.send({ action: "remove_cost", costId: c.id })}>Remove</button></span></li>)}
        </ul>
      ) : <p className="text-sm text-slate-600">No costs typed yet.</p>}
    </HmsCard>
  );
}

function PayDialog({ slug, view, onClose }: Props & { onClose: () => void }) {
  const { event: e, money: m } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}/money`, slug);
  const next = m.stages.find((s) => s.left > 0);
  const cautionLeft = Math.max(0, e.terms.cautionFee - m.cautionIn);
  const [requestId] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<"bill" | "caution">("bill");
  const [method, setMethod] = useState<Method>("cash");
  const [amount, setAmount] = useState(next ? show(next.left) : m.owed ? show(m.owed) : "");
  const [reference, setReference] = useState("");
  const [waiting, setWaiting] = useState<{ status: ConfirmationStatus; error: string | null } | null>(null);

  async function pay(extra?: object) {
    const a = await action.send({ action: "payment", kind, method, amount: num(amount), reference, requestId, ...extra });
    if (!a) return;
    if (a.code === "awaiting_confirmation" && a.confirmation) return setWaiting({ status: a.confirmation as ConfirmationStatus, error: extra && !/waiting for accounting/i.test(a.error ?? "") ? (a.error ?? null) : null });
    if (a.error) return setWaiting((w) => (w ? { ...w, error: a.error! } : null));
    toastSuccess("Payment recorded", a.receiptNumber ? `Receipt ${receiptCode(Number(a.receiptNumber))}.` : undefined);
    onClose();
  }
  if (waiting)
    return (
      <EventDialog title="Waiting for Accounts" action={{ ...action, error: "", needsPin: false }} submit="Waiting…" disabled onSubmit={() => undefined} onClose={onClose}>
        <PaymentConfirmationWait slug={slug} place="event" initial={waiting.status} busy={action.busy} serverError={waiting.error} onGoAhead={(f) => void pay(f)} onBack={() => setWaiting(null)} />
      </EventDialog>
    );
  return (
    <EventDialog title="Record a payment" description="Write down money you have already received." action={action} submit="Record the payment" onClose={onClose} onSubmit={() => void pay()} disabled={num(amount) <= 0}>
      <Choice label="What it is for" value={kind} options={[{ value: "bill", label: "The event" }, { value: "caution", label: "Caution fee" }]} onChange={(k) => { setKind(k); setAmount(k === "caution" ? show(cautionLeft || null) : show(next?.left ?? (m.owed || null))); }} />
      <Choice label="How they paid" value={method} options={METHODS} onChange={setMethod} />
      <Field id="p-amount" label="Amount" hint={kind === "bill" ? `${nairaEvent(m.owed)} left on the bill${next ? `. Next: ${next.label}, ${nairaEvent(next.left)}` : ""}.` : "This is given back after the event."}><NumberInput id="p-amount" required value={amount} onChange={setAmount} /></Field>
      <Field id="p-ref" label={method === "transfer" ? "Transfer reference or sender's name" : "Reference"} optional={method === "cash"}><input id="p-ref" maxLength={120} value={reference} onChange={(x) => setReference(x.target.value)} className={hmsInput} /></Field>
    </EventDialog>
  );
}

function MoneyDialog({ slug, view, open, onClose }: Props & { open: Exclude<NonNullable<Open>, { kind: "pay" }>; onClose: () => void }) {
  const { event: e, money: m, customers, cancel, refundable } = view;
  const action = useEventAction(`/api/hotel/events/${e.id}/money`, slug);
  const [requestId] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({
    kind: (refundable.bill > 0 ? "bill" : "caution") as "bill" | "caution", method: "cash" as Method, amount: open.kind === "refund" ? show(refundable.bill || refundable.caution) : "", reference: "", reason: "",
    state: (e.inspection?.state ?? "good") as "good" | "damaged", note: e.inspection?.note ?? "", fee: cancel ? show(cancel.fee) : "", unpaid: "invoice" as "invoice" | "waive", customerId: e.customerId ?? "", rooms: "keep" as "keep" | "release",
    costKind: "food" as keyof typeof COST_LABEL,
  });
  const [before, setBefore] = useState(e.inspection?.before ?? []);
  const [after, setAfter] = useState(e.inspection?.after ?? []);
  const [photos, setPhotos] = useState<string[]>([]);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const run = async (body: object, done?: (a: Record<string, unknown>) => void) => {
    const a = await action.send(body);
    if (!a || a.error) return;
    done?.(a);
    onClose();
  };
  const common = { action, onClose };
  const why = <Field id="m-why" label="Reason"><input id="m-why" required maxLength={500} value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput} /></Field>;
  const account = (
    <Field id="m-acc" label="Customer account for the invoice" hint={customers.length ? undefined : "There are no customer accounts yet. Accounts can add one."}>
      <select id="m-acc" required value={f.customerId} onChange={(x) => set({ customerId: x.target.value })} className={hmsInput}><option value="">Choose</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
    </Field>
  );

  switch (open.kind) {
    case "refund":
      return (
        <EventDialog {...common} title="Give money back" description="A manager or head of department approves this with a PIN." submit="Record it" disabled={num(f.amount) <= 0} onSubmit={(pin) => void run({ action: "refund", kind: f.kind, method: f.method, amount: num(f.amount), reference: f.reference, requestId, reason: f.reason, pin }, () => toastSuccess("Money given back"))}>
          <Choice label="From" value={f.kind} options={[...(refundable.bill > 0 ? [{ value: "bill" as const, label: `The bill, up to ${nairaEvent(refundable.bill)}` }] : []), ...(refundable.caution > 0 ? [{ value: "caution" as const, label: `Caution fee, up to ${nairaEvent(refundable.caution)}` }] : [])]} onChange={(kind) => set({ kind, amount: show(refundable[kind]) })} />
          <Choice label="How you give it back" value={f.method} options={METHODS} onChange={(method) => set({ method })} />
          <Field id="m-amount" label="Amount"><NumberInput id="m-amount" required value={f.amount} onChange={(amount) => set({ amount })} /></Field>
          <Field id="m-ref" label="Reference" optional><input id="m-ref" maxLength={120} value={f.reference} onChange={(x) => set({ reference: x.target.value })} className={hmsInput} /></Field>
          {why}
        </EventDialog>
      );
    case "reverse":
      return <EventDialog {...common} danger title={`Reverse ${nairaEvent(open.payment.amount)}?`} description="For a payment typed by mistake. It stays in the list, marked as reversed." submit="Reverse it" onSubmit={(pin) => void run({ action: "reverse", paymentId: open.payment.id, reason: f.reason, pin })}>{why}</EventDialog>;
    case "inspect":
      return (
        <EventDialog {...common} title="Hall check" submit="Save" onSubmit={() => void run({ action: "inspection", state: f.state, note: f.note, before, after })}>
          <Choice label="State of the hall" value={f.state} options={[{ value: "good", label: "In good order" }, { value: "damaged", label: "Damaged" }]} onChange={(state) => set({ state })} />
          <Field id="m-note" label="What you found" optional={f.state === "good"}><textarea id="m-note" rows={3} required={f.state === "damaged"} maxLength={2000} value={f.note} onChange={(x) => set({ note: x.target.value })} className={hmsInput} /></Field>
          <EventPhotos slug={slug} photos={before} onChange={setBefore} label="Photos before" />
          <EventPhotos slug={slug} photos={after} onChange={setAfter} label="Photos after" />
        </EventDialog>
      );
    case "damage": {
      const kept = Math.min(num(f.amount), m.cautionHeld);
      return (
        <EventDialog {...common} title="Charge for damage" submit="Charge it" disabled={!photos.length || num(f.amount) <= 0} onSubmit={() => void run({ action: "damage", amount: num(f.amount), reason: f.reason, photos })}>
          <Field id="m-dam" label="Amount" hint={num(f.amount) > 0 ? `${nairaEvent(kept)} from the caution fee, ${nairaEvent(num(f.amount) - kept)} on the bill.` : undefined}><NumberInput id="m-dam" required value={f.amount} onChange={(amount) => set({ amount })} /></Field>
          <Field id="m-what" label="What was damaged"><input id="m-what" required maxLength={500} value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput} /></Field>
          <EventPhotos slug={slug} photos={photos} onChange={setPhotos} label="Add a photo of the damage" />
        </EventDialog>
      );
    }
    case "cancel": {
      if (!cancel) return null;
      const fee = numOrNull(f.fee) ?? cancel.fee;
      const s = settleFee(fee, m.paid);
      return (
        <EventDialog {...common} danger title="Cancel this event?" description={`It is ${cancel.days} ${cancel.days === 1 ? "day" : "days"} away. The terms let the hotel keep ${cancel.keepPercent}%: ${nairaEvent(cancel.fee)}.`} submit="Cancel the event"
          onSubmit={(pin) => void run({ action: "cancel", reason: f.reason, fee: numOrNull(f.fee), unpaid: f.unpaid, customerId: f.customerId || null, rooms: e.roomGroupId ? f.rooms : null, pin }, (a) => toastSuccess("Event cancelled", Number(a.refund) > 0 ? `Give back ${nairaEvent(Number(a.refund))} from Payments.` : undefined))}>
          {why}
          <Field id="m-fee" label="Cancellation fee" hint="A lower fee needs a manager's PIN."><NumberInput id="m-fee" required value={f.fee} onChange={(v) => set({ fee: v })} /></Field>
          <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-800">They paid {nairaEvent(m.paid)}. The hotel keeps {nairaEvent(s.kept)}{s.refund > 0 ? ` and gives back ${nairaEvent(s.refund)}` : ""}{s.owed > 0 ? `. ${nairaEvent(s.owed)} is still owed` : ""}.</p>
          {s.owed > 0 ? <><Choice label="What is still owed" value={f.unpaid} options={[{ value: "invoice", label: "Send an invoice" }, { value: "waive", label: "Let it go" }]} onChange={(unpaid) => set({ unpaid })} />{f.unpaid === "invoice" ? account : null}</> : null}
          {e.roomGroupId ? <div><p className="mb-1 text-sm font-medium text-slate-800">The rooms linked to it</p><Choice label="The rooms linked to it" value={f.rooms} options={[{ value: "keep", label: "Keep the rooms" }, { value: "release", label: "Front desk should cancel them" }]} onChange={(rooms) => set({ rooms })} /></div> : null}
        </EventDialog>
      );
    }
    case "close":
      return (
        <EventDialog {...common} title="Close the event?" description={m.owed > 0 ? `${nairaEvent(m.owed)} goes on an invoice. A manager or head of department approves this.` : "The bill is locked after this."} submit="Close it" onSubmit={(pin) => void run({ action: "close", customerId: f.customerId || null, pin }, () => toastSuccess("Event closed"))}>
          {m.owed > 0 ? account : null}
        </EventDialog>
      );
    case "reopen":
      return <EventDialog {...common} title="Open this event again?" description="The closing entry in the accounts is undone until you close it again." submit="Open it again" onSubmit={(pin) => void run({ action: "reopen", reason: f.reason, pin })}>{why}</EventDialog>;
    case "cost":
      return (
        <EventDialog {...common} title="Add a cost" submit="Add it" disabled={num(f.amount) <= 0} onSubmit={() => void run({ action: "add_cost", kind: f.costKind, description: f.reason, amount: num(f.amount) })}>
          <Field id="m-ck" label="Type"><select id="m-ck" value={f.costKind} onChange={(x) => set({ costKind: x.target.value as keyof typeof COST_LABEL })} className={hmsInput}>{Object.entries(COST_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field id="m-cd" label="What it was for"><input id="m-cd" required maxLength={200} value={f.reason} onChange={(x) => set({ reason: x.target.value })} className={hmsInput} /></Field>
          <Field id="m-ca" label="Amount"><NumberInput id="m-ca" required value={f.amount} onChange={(amount) => set({ amount })} /></Field>
        </EventDialog>
      );
  }
}
