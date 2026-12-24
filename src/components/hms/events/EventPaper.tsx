import type { EventView } from "@/lib/hms/events/view";
import type { EventSheet } from "@/lib/hms/events/work";
import type { QuoteSnapshot } from "@/lib/hms/events/load";
import { EVENT_DEPARTMENT_LABEL, LAYOUT_LABEL, cancelStepsText, eventTypeLabel, formatDay, formatMoment, formatWhen, lineAmount, lineQuantity, nairaEvent, receiptCode, type BillLine, type EventDepartment } from "@/lib/hms/events/shared";

/* The papers a hotel hands over or pins up. Plain black on white, so any printer can manage them. */

type Hotel = { name: string; logoUrl: string | null };
type Line = BillLine & { description: string; unit: string; priceNote?: string | null };
type Totals = QuoteSnapshot["totals"];

export function PaperHead({ hotel, title, code, note }: { hotel: Hotel; title: string; code: string; note?: string }) {
  return (
    <header className="flex items-start justify-between gap-6 border-b border-slate-400 pb-4">
      <div className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {hotel.logoUrl ? <img src={hotel.logoUrl} alt="" className="h-14 w-14 object-contain" /> : null}
        <p className="text-lg font-semibold">{hotel.name}</p>
      </div>
      <div className="text-right"><h1 className="text-xl font-semibold">{title}</h1><p className="text-sm">{code}</p>{note ? <p className="text-sm">{note}</p> : null}</div>
    </header>
  );
}

const H = ({ children }: { children: React.ReactNode }) => <h2 className="mb-1 mt-5 text-sm font-semibold">{children}</h2>;

export function BillTable({ lines, guests, totals }: { lines: Line[]; guests: number; totals: Totals }) {
  const sums: [string, number][] = [["Discount", -totals.discount], ["Service charge", totals.service], ["State levy", totals.levy], ["VAT", totals.vat]];
  return (
    <table className="w-full text-sm">
      <thead><tr className="border-b border-slate-400 text-left"><th className="py-1.5 pr-2 font-semibold">Item</th><th className="py-1.5 pr-2 text-right font-semibold">Quantity</th><th className="py-1.5 pr-2 text-right font-semibold">Price</th><th className="py-1.5 text-right font-semibold">Amount</th></tr></thead>
      <tbody>
        {lines.filter((l) => l.kind !== "discount").map((l, i) => (
          <tr key={i} className="break-inside-avoid border-b border-slate-200 align-top"><td className="py-1.5 pr-2">{l.description}{l.priceNote ? <span className="block text-xs">{l.priceNote}</span> : null}</td><td className="py-1.5 pr-2 text-right tabular-nums">{lineQuantity(l, guests).toLocaleString("en-NG")} {l.unit}</td><td className="py-1.5 pr-2 text-right tabular-nums">{l.kind === "included" ? "Included" : nairaEvent(l.unitPrice)}</td><td className="py-1.5 text-right tabular-nums">{l.kind === "included" ? "" : nairaEvent(lineAmount(l, guests))}</td></tr>
        ))}
      </tbody>
      <tfoot>
        {sums.filter(([, v]) => v !== 0).map(([k, v]) => <tr key={k}><td colSpan={3} className="pr-2 pt-1 text-right">{k}</td><td className="pt-1 text-right tabular-nums">{nairaEvent(v)}</td></tr>)}
        <tr className="text-base font-semibold"><td colSpan={3} className="pr-2 pt-2 text-right">Total</td><td className="pt-2 text-right tabular-nums">{nairaEvent(totals.total)}</td></tr>
      </tfoot>
    </table>
  );
}

/** The body of a quote: also what the customer reads on the online link. */
export function QuoteBody({ s, timeZone }: { s: Omit<QuoteSnapshot, "fingerprint">; timeZone: string }) {
  return (
    <>
      <section className="mt-4 text-sm">
        <p className="text-base font-semibold">{s.title}</p>
        <p>{s.customerName}{s.company ? `, ${s.company}` : ""}{s.phone ? `, ${s.phone}` : ""}</p>
        <p>{eventTypeLabel(s.eventType)} for {s.guests.toLocaleString("en-NG")} guests</p>
        <ul className="mt-2">{s.sessions.map((x, i) => <li key={i}><strong>{x.hallName}</strong>{x.title ? `, ${x.title}` : ""}: {formatWhen(x.startsAt, x.endsAt, timeZone)}, {LAYOUT_LABEL[x.layout].toLowerCase()}</li>)}</ul>
      </section>
      <div className="mt-4 overflow-x-auto"><BillTable lines={s.lines} guests={s.guests} totals={s.totals} /></div>
      <H>Payments</H>
      <ul className="text-sm">{s.stages.map((x, i) => <li key={i} className="flex justify-between gap-4 py-0.5"><span>{x.label} ({x.percent}%){x.dueOn ? `, by ${formatDay(x.dueOn)}` : ""}</span><span className="tabular-nums">{nairaEvent((s.totals.total * x.percent) / 100)}</span></li>)}</ul>
      {s.cautionFee > 0 ? <p className="mt-1 text-sm">A caution fee of {nairaEvent(s.cautionFee)} is paid on top. It is given back after the event if nothing is damaged.</p> : null}
      {s.cancellationSteps.length ? <><H>If you cancel</H><ul className="list-disc pl-5 text-sm">{cancelStepsText(s.cancellationSteps).map((x) => <li key={x}>{x}.</li>)}</ul></> : null}
      {s.terms ? <><H>Terms</H><p className="whitespace-pre-line text-sm">{s.terms}</p></> : null}
    </>
  );
}

const Sign = ({ who, image, name }: { who: string; image?: string | null; name?: string | null }) => (
  <div className="w-56 text-sm">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <div className="h-16 border-b border-slate-500">{image ? <img src={image} alt="Signature" className="h-full object-contain" /> : null}</div>
    <p className="mt-1">{name || who}</p>
  </div>
);
export const Signatures = ({ image, name }: { image?: string | null; name?: string | null }) => <div className="mt-10 flex break-inside-avoid justify-between gap-8"><Sign who="For the customer: name, signature and date" image={image} name={name} /><Sign who="For the hotel: name, signature and date" /></div>;

const METHOD: Record<string, string> = { cash: "cash", pos: "POS", transfer: "bank transfer" };

export function ReceiptPaper({ view, payment }: { view: EventView; payment: EventView["event"]["payments"][number] }) {
  const { event: e, money: m } = view;
  const out = payment.direction === "out";
  return (
    <div className="mt-6 space-y-3 text-base">
      {payment.status !== "recorded" ? <p className="border border-slate-900 p-2 text-center font-semibold">Not valid. This payment was {payment.status === "rejected" ? "not received" : "reversed"}.</p> : null}
      <p>{out ? "Paid back to" : "Received from"} <strong>{e.customerName}</strong>{e.company ? ` (${e.company})` : ""}</p>
      <p className="text-2xl font-semibold tabular-nums">{nairaEvent(payment.amount)}</p>
      <p>{payment.kind === "caution" ? "Caution fee" : out ? "Refund" : "Payment"} for {e.title} ({e.code}){e.startsAt && e.endsAt ? `, ${formatWhen(e.startsAt, e.endsAt, view.timeZone)}` : ""}</p>
      <p>By {METHOD[payment.method ?? ""] ?? payment.method}{payment.reference ? `, reference ${payment.reference}` : ""}, on {formatMoment(payment.recordedAt, view.timeZone)}{payment.recordedByName ? `, recorded by ${payment.recordedByName}` : ""}.</p>
      {payment.kind === "bill" ? <p>Left to pay today: {nairaEvent(m.owed)}</p> : <p>The caution fee is given back after the event if nothing is damaged.</p>}
    </div>
  );
}

/** The whole account in one paper: the event, its payments, the caution fee and the rooms the organiser pays for. */
export function StatementPaper({ view }: { view: EventView }) {
  const { event: e, money: m, rooms } = view;
  const mine = rooms?.rooms.filter((r) => r.organiserPays) ?? [];
  const row = (k: string, v: number, strong = false) => <div className={`flex justify-between gap-4 py-0.5 ${strong ? "border-t border-slate-400 font-semibold" : ""}`}><dt>{k}</dt><dd className="tabular-nums">{nairaEvent(v)}</dd></div>;
  return (
    <div className="mt-4 text-sm">
      <p className="text-base font-semibold">{e.title}</p><p>{e.customerName}{e.company ? `, ${e.company}` : ""}</p>
      <H>Payments</H>
      <ul>{e.payments.filter((p) => p.status === "recorded").map((p) => <li key={p.id} className="flex justify-between gap-4 border-b border-slate-200 py-1"><span>{formatMoment(p.recordedAt, view.timeZone)}, {p.kind === "caution" ? `caution fee ${p.direction === "in" ? "taken" : p.direction === "out" ? "given back" : "kept for damage"}` : p.direction === "in" ? "payment" : "refund"}{p.receiptNumber ? `, ${receiptCode(p.receiptNumber)}` : ""}</span><span className="tabular-nums">{p.direction === "out" ? "−" : ""}{nairaEvent(p.amount)}</span></li>)}</ul>
      <H>The event</H>
      <dl>{row(e.stage === "cancelled" ? "Cancellation fee" : "Total", e.stage === "cancelled" ? (e.cancelFee ?? 0) : m.total)}{row("Paid", m.paid)}{row("Left to pay", m.owed, true)}{m.cautionHeld ? row("Caution fee held", m.cautionHeld) : null}</dl>
      {mine.length ? <><H>Rooms the organiser pays for</H><ul>{mine.map((r) => <li key={r.reservationId} className="flex justify-between gap-4 border-b border-slate-200 py-1"><span>{r.guestName}{r.roomCode ? `, room ${r.roomCode}` : ""}, {r.code}</span><span className="tabular-nums">{nairaEvent(r.balance)}</span></li>)}</ul><dl className="mt-2">{row("Event and rooms together", m.owed + (rooms?.organiserOwes ?? 0), true)}</dl></> : null}
    </div>
  );
}

/** For the kitchen door and the hall. No prices anywhere on it. */
export function SheetPaper({ s, timeZone }: { s: EventSheet; timeZone: string }) {
  return (
    <div className="mt-4 text-sm">
      <p className="text-base font-semibold">{s.title}</p>
      <p>{eventTypeLabel(s.eventType)}, <strong>{(s.guestsActual ?? s.guests).toLocaleString("en-NG")} guests</strong>{s.guestsAreFinal ? "" : " (not final)"}{s.ownerName ? `. Looked after by ${s.ownerName}` : ""}</p>
      <ul className="mt-2">{s.sessions.map((x) => <li key={x.id}><strong>{x.hallName}</strong>{x.title ? `, ${x.title}` : ""}: {formatWhen(x.startsAt, x.endsAt, timeZone)}, {LAYOUT_LABEL[x.layout].toLowerCase()}. Set up {x.setupMinutes} minutes before.</li>)}</ul>
      {s.dietaryNotes ? <p className="mt-3 border border-slate-900 p-2"><strong>Dietary notes:</strong> {s.dietaryNotes}</p> : null}
      {s.menu.length ? <><H>Menu</H><ul>{s.menu.map((x) => <li key={x.id} className="flex justify-between gap-4 border-b border-slate-200 py-1"><span>{x.serveAt ? <strong>{x.serveAt} </strong> : null}{x.name}{x.notes ? ` (${x.notes})` : ""}</span><span>{x.portions.toLocaleString("en-NG")} portions</span></li>)}</ul></> : null}
      {s.items.length ? <><H>What to bring out</H><ul>{s.items.map((x, i) => <li key={i} className="flex justify-between gap-4 border-b border-slate-200 py-1"><span>{x.description}</span><span>{x.quantity.toLocaleString("en-NG")} {x.unit}</span></li>)}</ul></> : null}
      {s.tasks.length ? <><H>Tasks</H><ul>{s.tasks.map((t) => <li key={t.id} className="flex gap-2 py-1"><span aria-hidden className="mt-0.5 inline-block h-4 w-4 shrink-0 border border-slate-700 text-center text-xs leading-4">{t.doneAt ? "✓" : ""}</span><span>{EVENT_DEPARTMENT_LABEL[t.department as EventDepartment] ?? t.department}: {t.title}{t.dueAt ? `, by ${formatMoment(t.dueAt, timeZone)}` : ""}</span></li>)}</ul></> : null}
      {s.contacts.length || s.vendors.length ? <><H>People and vendors</H><ul>{[...s.contacts.map((c) => [c.name, c.role, c.phone]), ...s.vendors.map((v) => [v.name, v.service, v.phone])].map((x, i) => <li key={i}>{x.filter(Boolean).join(", ")}</li>)}</ul></> : null}
      {s.notes ? <><H>Notes</H><p className="whitespace-pre-line">{s.notes}</p></> : null}
    </div>
  );
}
