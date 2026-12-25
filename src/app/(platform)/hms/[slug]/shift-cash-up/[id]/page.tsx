import type { Metadata } from "next";
import { notFound } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { PrintButton } from "@/components/hms/hr/PrintButton";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { listShiftLines, takingsByPerson } from "@/lib/hms/cashier/shift-lines";
import { getShiftById, listAdjustments, shiftFigures } from "@/lib/hms/cashier/shifts";
import { formatPricingAmount } from "@/lib/hms/room-pricing";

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

  const [figures, adjustments, lines] = await Promise.all([
    shiftFigures(auth.service, shift),
    listAdjustments(auth.service, auth.tenant.id, [shift.id]),
    listShiftLines(auth.service, shift),
  ]);
  // More than one person used this drawer: say what each of them took.
  const people = takingsByPerson(lines);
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
                  <span>{e.kind === "paid_in" ? "Paid in" : e.kind === "paid_out" ? "Paid out" : "Cash drop"}: {e.reason} <span className="text-slate-500">· {when(e.created_at)}{e.created_by_name ? ` · ${e.created_by_name}` : ""}</span></span>
                  <span className="tabular-nums">{money(e.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {people.length > 1 ? (
          <section aria-labelledby="cu-people">
            <h2 id="cu-people" className="mb-1 text-base font-semibold">What each person took</h2>
            <table className="w-full">
              <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1">Person</th><th className="py-1 text-right">Cash</th><th className="py-1 text-right">Card machine</th><th className="py-1 text-right">Bank transfer</th><th className="py-1 text-right">Total</th></tr></thead>
              <tbody className="[&_td]:py-1">
                {people.map((p) => (
                  <tr key={p.by ?? "system"}>
                    <td className="pr-2">{p.name}</td>
                    <td className="text-right tabular-nums">{money(p.cash)}</td>
                    <td className="text-right tabular-nums">{money(p.pos)}</td>
                    <td className="text-right tabular-nums">{money(p.transfer)}</td>
                    <td className="text-right font-semibold tabular-nums">{money(p.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-xs text-slate-600">After refunds. The opening float, money paid in or out and cash drops are not included.</p>
          </section>
        ) : null}

        {lines.length > 0 ? (
          <section aria-labelledby="cu-lines">
            <h2 id="cu-lines" className="mb-1 text-base font-semibold">Payments and refunds in this shift</h2>
            <table className="w-full">
              <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1">Time</th><th className="py-1">What</th><th className="py-1">Taken by</th><th className="py-1">How</th><th className="py-1 text-right">Amount</th></tr></thead>
              <tbody className="[&_td]:py-0.5">
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap pr-2 text-slate-600">{when(l.at)}</td>
                    <td className="pr-2">{l.what}</td>
                    <td className="pr-2">{l.byName}</td>
                    <td className="pr-2">{METHOD[l.method]}</td>
                    <td className="text-right tabular-nums">{money(l.amount)}</td>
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
