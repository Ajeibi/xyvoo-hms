import type { Metadata } from "next";
import { notFound } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { PrintButton } from "@/components/hms/hr/PrintButton";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { getShiftById, listAdjustments, shiftFigures } from "@/lib/hms/cashier/shifts";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { countsWholeDesk, deskTakings } from "@/lib/hms/shifts/desk-takings";

export const metadata: Metadata = { title: "Cash-up", robots: { index: false, follow: false } };

const METHOD: Record<string, string> = { cash: "Cash", pos: "Card machine", transfer: "Bank transfer" };

function when(iso: string | null | undefined, timeZone?: string) {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) });
}

/**
 * The printable cash-up for one money shift (Front Desk or Cashier): the float, what came in and went out,
 * the count by note and coin, the variance, the card and transfer check, and a line for each signature.
 * The person sees their own shifts; managers and Accounts see everyone's.
 */
export default async function ShiftCashUpPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const page = await loadCashierPage(slug, ["cashier-shifts", "frontdesk"]);
  if (!page) notFound();
  const { auth, currency, hotelName } = page;
  const shift = await getShiftById(auth.service, auth.tenant.id, id);
  if (!shift || (shift.opened_by !== auth.user.id && !auth.seesAll)) notFound();

  const until = shift.closed_at ?? new Date(Date.now() + 60_000).toISOString();
  // The desk's shared drawer lists what everyone took into it, by the same rule its totals use.
  const wholeDesk = countsWholeDesk(shift);
  const db = auth.service.schema("hotel");
  let otherQ = db.from("folio_transactions").select("id,created_at,kind,method,amount,description,reference,voided_at,posted_by,metadata").eq("tenant_id", auth.tenant.id).in("method", ["pos", "card", "transfer"]).gte("created_at", shift.opened_at).lt("created_at", until);
  // Card deposits taken, and those given back: the same ones the card total counts (expectedCardInFloat).
  let cardInQ = db.from("reservation_deposits").select("id,received_at,amount,reference,created_by").eq("tenant_id", auth.tenant.id).in("method", ["card", "pos"]).gte("received_at", shift.opened_at).lt("received_at", until);
  let cardOutQ = db.from("reservation_deposits").select("id,settled_at,amount,settle_reference,settled_by").eq("tenant_id", auth.tenant.id).eq("status", "refunded").eq("settle_method", "pos").gte("settled_at", shift.opened_at).lt("settled_at", until);
  if (!wholeDesk) {
    otherQ = otherQ.eq("posted_by", shift.opened_by);
    cardInQ = cardInQ.eq("created_by", shift.opened_by);
    cardOutQ = cardOutQ.eq("settled_by", shift.opened_by);
  }
  const [figures, adjustments, cashLines, otherAll, depositsIn, depositsOut, cardInAll, cardOutAll, atDesk] = await Promise.all([
    shiftFigures(auth.service, shift),
    listAdjustments(auth.service, auth.tenant.id, [shift.id]),
    auth.service.schema("hotel").from("folio_transactions").select("id,created_at,kind,method,amount,description,reference,voided_at").eq("tenant_id", auth.tenant.id).eq("cash_float_session_id", shift.id),
    otherQ,
    // Deposits taken in cash into this drawer, and deposits paid back out of it: both count in the expected cash.
    auth.service.schema("hotel").from("reservation_deposits").select("id,received_at,amount,reference").eq("tenant_id", auth.tenant.id).eq("cash_float_session_id", shift.id),
    auth.service.schema("hotel").from("reservation_deposits").select("id,settled_at,amount,reference").eq("tenant_id", auth.tenant.id).eq("settle_cash_float_session_id", shift.id).eq("status", "refunded"),
    cardInQ,
    cardOutQ,
    wholeDesk ? deskTakings(auth.service, shift, until) : null,
  ]);
  const otherLines = (otherAll.data ?? []).filter((l) => !atDesk || atDesk({ by: l.posted_by, at: l.created_at, shiftId: (l.metadata as { shift_id?: string } | null)?.shift_id }));
  const cardDepositsIn = (cardInAll.data ?? []).filter((d) => !atDesk || atDesk({ by: d.created_by, at: d.received_at }));
  const cardDepositsOut = (cardOutAll.data ?? []).filter((d) => !atDesk || atDesk({ by: d.settled_by, at: d.settled_at }));
  const depositLines = [
    ...(depositsIn.data ?? []).map((d) => ({ id: `dep-in-${d.id}`, created_at: d.received_at, kind: "payment", method: "cash", amount: d.amount, description: "Reservation deposit", reference: d.reference, voided_at: null })),
    ...(depositsOut.data ?? []).map((d) => ({ id: `dep-out-${d.id}`, created_at: d.settled_at, kind: "refund", method: "cash", amount: d.amount, description: "Reservation deposit refunded", reference: d.reference, voided_at: null })),
    ...cardDepositsIn.map((d) => ({ id: `card-in-${d.id}`, created_at: d.received_at, kind: "payment", method: "pos", amount: d.amount, description: "Reservation deposit", reference: d.reference, voided_at: null })),
    ...cardDepositsOut.map((d) => ({ id: `card-out-${d.id}`, created_at: d.settled_at, kind: "refund", method: "pos", amount: d.amount, description: "Reservation deposit refunded", reference: d.settle_reference, voided_at: null })),
  ];
  const seen = new Set<string>();
  const lines = [...(cashLines.data ?? []), ...otherLines, ...depositLines]
    .filter((l) => (seen.has(l.id as string) ? false : (seen.add(l.id as string), true)))
    .filter((l) => !l.voided_at)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const money = (n: number | null | undefined) => (n == null ? "–" : formatPricingAmount(n, currency));
  const denoms = Object.entries(shift.count_breakdown?.denominations ?? {})
    .map(([d, c]) => [Number(d), Number(c)] as const)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[0] - a[0]);
  const f = figures.cash;

  return (
    <HMSLayout slug={slug}>
      <div className="mx-auto max-w-3xl space-y-5 bg-white p-6 text-sm text-slate-900 print:max-w-none print:p-0">
        <div className="flex items-start justify-between gap-4 print:hidden">
          <a href={shift.opened_by === auth.user.id ? `/hms/${slug}/frontdesk/shift` : `/hms/${slug}/cashier/shifts`} className="text-sm font-medium text-blue-700 underline">
            Back to shifts
          </a>
          <PrintButton />
        </div>

        <header className="border-b border-slate-300 pb-3">
          <p className="text-xs uppercase tracking-wide text-slate-500">{hotelName}</p>
          <h1 className="text-2xl font-semibold">Cash-up{shift.desk_drawer ? " · desk drawer" : ""}</h1>
          <p className="text-slate-700">
            {shift.opened_by_name ?? "Staff"} · opened {when(shift.opened_at)} · {shift.closed_at ? `closed ${when(shift.closed_at)}${shift.closed_by_name && shift.closed_by_name !== shift.opened_by_name ? ` by ${shift.closed_by_name}` : ""}` : "still open"}
          </p>
          {!shift.closed_at ? <p className="mt-1 font-medium text-amber-800">This shift is still open: the figures are what should be in the drawer right now.</p> : null}
        </header>

        <section aria-labelledby="cu-cash">
          <h2 id="cu-cash" className="mb-1 text-base font-semibold">Cash</h2>
          <table className="w-full">
            <tbody className="[&_td]:py-1">
              <tr><td>Opening float</td><td className="text-right tabular-nums">{money(f.opening)}</td></tr>
              <tr><td>Cash from guests (after refunds and change)</td><td className="text-right tabular-nums">{money(f.fromGuests)}</td></tr>
              <tr><td>Paid in</td><td className="text-right tabular-nums">{money(f.paidIn)}</td></tr>
              <tr><td>Paid out</td><td className="text-right tabular-nums">−{money(f.paidOut)}</td></tr>
              <tr><td>Cash drops</td><td className="text-right tabular-nums">−{money(f.drops)}</td></tr>
              <tr className="border-t border-slate-300 font-semibold"><td>Expected in the drawer</td><td className="text-right tabular-nums">{money(shift.closed_at ? shift.expected_balance : f.expected)}</td></tr>
              {shift.closed_at ? (
                <>
                  <tr className="font-semibold"><td>Counted</td><td className="text-right tabular-nums">{money(shift.closing_balance)}</td></tr>
                  <tr className={`font-semibold ${shift.variance ? "text-red-800" : "text-emerald-800"}`}><td>Variance{shift.variance ? (shift.variance < 0 ? " (short)" : " (over)") : ""}</td><td className="text-right tabular-nums">{money(shift.variance)}</td></tr>
                </>
              ) : null}
            </tbody>
          </table>
          {shift.variance_reason ? <p className="mt-1 text-slate-700">Reason given: {shift.variance_reason}</p> : null}
        </section>

        {denoms.length > 0 || (shift.count_breakdown?.other ?? 0) > 0 ? (
          <section aria-labelledby="cu-count">
            <h2 id="cu-count" className="mb-1 text-base font-semibold">The count</h2>
            <table className="w-full">
              <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1">Note or coin</th><th className="py-1 text-right">How many</th><th className="py-1 text-right">Value</th></tr></thead>
              <tbody className="[&_td]:py-0.5">
                {denoms.map(([d, c]) => (
                  <tr key={d}><td className="tabular-nums">{d.toLocaleString("en-NG")}</td><td className="text-right tabular-nums">{c}</td><td className="text-right tabular-nums">{money(d * c)}</td></tr>
                ))}
                {(shift.count_breakdown?.other ?? 0) > 0 ? <tr><td>Other loose cash</td><td /><td className="text-right tabular-nums">{money(shift.count_breakdown?.other ?? 0)}</td></tr> : null}
              </tbody>
            </table>
          </section>
        ) : null}

        <section aria-labelledby="cu-noncash">
          <h2 id="cu-noncash" className="mb-1 text-base font-semibold">Card machine and bank transfers</h2>
          <table className="w-full">
            <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1" /><th className="py-1 text-right">System</th><th className="py-1 text-right">Reported</th><th className="py-1 text-right">Checked</th></tr></thead>
            <tbody className="[&_td]:py-1">
              <tr><td>Card machine</td><td className="text-right tabular-nums">{money(shift.card_expected ?? figures.card.total)}</td><td className="text-right tabular-nums">{money(shift.card_reported)}</td><td className="text-right">{shift.non_cash_ticks?.card ? "Yes" : "No"}</td></tr>
              <tr><td>Bank transfer</td><td className="text-right tabular-nums">{money(shift.transfer_expected ?? figures.transfer.total)}</td><td className="text-right tabular-nums">{money(shift.transfer_reported)}</td><td className="text-right">{shift.non_cash_ticks?.transfer ? "Yes" : "No"}</td></tr>
            </tbody>
          </table>
        </section>

        {figures.events.length > 0 ? (
          <section aria-labelledby="cu-events">
            <h2 id="cu-events" className="mb-1 text-base font-semibold">Paid in, paid out and drops</h2>
            <ul className="divide-y divide-slate-200">
              {figures.events.map((e) => (
                <li key={e.id} className="flex justify-between gap-3 py-1">
                  <span>{e.kind === "paid_in" ? "Paid in" : e.kind === "paid_out" ? "Paid out" : "Cash drop"}: {e.reason} <span className="text-slate-500">· {when(e.created_at)}</span></span>
                  <span className="tabular-nums">{money(e.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {lines.length > 0 ? (
          <section aria-labelledby="cu-lines">
            <h2 id="cu-lines" className="mb-1 text-base font-semibold">Payments and refunds in this shift</h2>
            <table className="w-full">
              <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1">Time</th><th className="py-1">What</th><th className="py-1">How</th><th className="py-1 text-right">Amount</th></tr></thead>
              <tbody className="[&_td]:py-0.5">
                {lines.map((l) => (
                  <tr key={l.id as string}>
                    <td className="whitespace-nowrap pr-2 text-slate-600">{when(l.created_at as string)}</td>
                    <td className="pr-2">{(l.description as string | null) ?? (l.kind as string)}</td>
                    <td className="pr-2">{METHOD[l.method as string] ?? (l.method as string)}</td>
                    <td className="text-right tabular-nums">{money(Math.abs(Number(l.amount)) * (l.kind === "refund" ? -1 : 1))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        {adjustments.length > 0 ? (
          <section aria-labelledby="cu-adj">
            <h2 id="cu-adj" className="mb-1 text-base font-semibold">Corrections after closing</h2>
            <ul className="divide-y divide-slate-200">
              {adjustments.map((a) => (
                <li key={a.id} className="flex justify-between gap-3 py-1"><span>{a.reason} <span className="text-slate-500">· {a.approved_by_name ?? a.created_by_name}</span></span><span className="tabular-nums">{money(a.amount)}</span></li>
              ))}
            </ul>
          </section>
        ) : null}

        {shift.notes ? <p><span className="font-semibold">Notes:</span> {shift.notes}</p> : null}

        <section className="grid grid-cols-2 gap-8 pt-8" aria-label="Signatures">
          <div><div className="border-t border-slate-400 pt-1">Counted by{shift.opened_by_name ? `: ${shift.opened_by_name}` : ""}</div></div>
          <div><div className="border-t border-slate-400 pt-1">Checked by{shift.second_approver_name ? `: ${shift.second_approver_name}` : shift.reviewed_by_name ? `: ${shift.reviewed_by_name}` : ""}</div></div>
        </section>
      </div>
    </HMSLayout>
  );
}
