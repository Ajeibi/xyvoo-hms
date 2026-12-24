import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BillTable, PaperHead, QuoteBody, ReceiptPaper, SheetPaper, Signatures, StatementPaper } from "@/components/hms/events/EventPaper";
import { PaperFrame } from "@/components/hms/events/PaperFrame";
import { getEvent } from "@/lib/hms/events/bookings";
import { hotelOf } from "@/lib/hms/events/customer";
import { loadEventsPage } from "@/lib/hms/events/page";
import { EventError } from "@/lib/hms/events/spaces";
import { formatDay, formatMoment, formatWhen, nairaEvent, receiptCode } from "@/lib/hms/events/shared";
import { loadEventView } from "@/lib/hms/events/view";
import { eventDepartmentsFor, toSheet } from "@/lib/hms/events/work";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";

export const metadata: Metadata = { title: "Print event paper", robots: { index: false } };

const Say = ({ children }: { children: React.ReactNode }) => <p className="p-8 text-base text-slate-700">{children}</p>;

/** ?doc=quote|bill|receipt|statement|sheet. The sheet has no prices, so more departments may print it. */
export default async function EventPrintPage({ params, searchParams }: { params: Promise<{ slug: string; eventId: string }>; searchParams: Promise<{ doc?: string; quote?: string; payment?: string }> }) {
  const [{ slug, eventId }, q] = await Promise.all([params, searchParams]);
  const member = await requireHotelApiMember(slug);
  if ("error" in member && member.status === 401) redirect(`/auth/login?from=${encodeURIComponent(`/hms-print/${slug}/event/${eventId}?doc=${q.doc ?? "bill"}`)}`);
  return paper(slug, eventId, q).catch((error: unknown) => {
    if (error instanceof EventError) return <Say>{error.message}</Say>;
    throw error;
  });
}

async function paper(slug: string, eventId: string, q: { doc?: string; quote?: string; payment?: string }) {
  if (q.doc === "sheet") {
    const page = await loadEventsPage(slug, ["events-sheet", "events"]);
    if (!page) return <Say>You don&apos;t have access to event sheets.</Say>;
    const s = toSheet(await getEvent(page.ctx, eventId), eventDepartmentsFor({ role: page.auth.role, departmentRoles: page.auth.departmentRoles }));
    return <PaperFrame><PaperHead hotel={await hotelOf(page.ctx.db, page.ctx.tenantId)} title="Event sheet" code={s.code} note={`Version ${s.version}${s.issuedAt ? `, ${formatMoment(s.issuedAt, page.ctx.timeZone)}` : ""}`} /><SheetPaper s={s} timeZone={page.ctx.timeZone} /></PaperFrame>;
  }
  const page = await loadEventsPage(slug, ["events", "events-money"]);
  if (!page) return <Say>You don&apos;t have access to event bills.</Say>;
  const hotel = await hotelOf(page.ctx.db, page.ctx.tenantId);
  if (q.doc === "quote") {
    const e = await getEvent(page.ctx, eventId);
    const quote = e.quotes.find((x) => x.id === q.quote) ?? e.quotes[0];
    if (!quote) return <Say>There is no quote for this event yet.</Say>;
    return (
      <PaperFrame>
        <PaperHead hotel={hotel} title="Quote" code={`${e.code}, version ${quote.version}`} note={`Good until ${formatDay(quote.validUntil)}`} />
        <QuoteBody s={quote.snapshot} timeZone={page.ctx.timeZone} />
        {quote.acceptedAt ? <p className="mt-6 text-sm">Accepted by {quote.acceptedName} on {formatMoment(quote.acceptedAt, page.ctx.timeZone)}.</p> : null}
        <Signatures image={quote.signature} name={quote.acceptedName} />
      </PaperFrame>
    );
  }
  const view = await loadEventView(page, eventId);
  const { event: e, money: m } = view;
  if (q.doc === "receipt") {
    const payment = e.payments.find((p) => p.id === q.payment);
    if (!payment) return <Say>That payment wasn&apos;t found.</Say>;
    return <PaperFrame><PaperHead hotel={hotel} title={payment.direction === "out" ? "Refund receipt" : "Receipt"} code={payment.receiptNumber ? receiptCode(payment.receiptNumber) : e.code} /><ReceiptPaper view={view} payment={payment} /><Signatures /></PaperFrame>;
  }
  if (q.doc === "statement") return <PaperFrame><PaperHead hotel={hotel} title="Statement" code={e.code} note={formatDay(view.today)} /><StatementPaper view={view} /></PaperFrame>;
  return (
    <PaperFrame>
      <PaperHead hotel={hotel} title="Event bill" code={e.code} note={formatDay(view.today)} />
      <div className="my-4 text-sm"><p className="text-base font-semibold">{e.title}</p><p>{e.customerName}{e.company ? `, ${e.company}` : ""}</p>{e.startsAt && e.endsAt ? <p>{formatWhen(e.startsAt, e.endsAt, view.timeZone)}, {m.guests.toLocaleString("en-NG")} guests</p> : null}</div>
      <BillTable lines={e.lines} guests={m.guests} totals={m.totals} />
      <p className="mt-2 text-right text-sm">Paid: {nairaEvent(m.paid)}</p>
      <p className="text-right text-base font-semibold">Left to pay: {nairaEvent(m.owed)}</p>
      <Signatures />
    </PaperFrame>
  );
}
