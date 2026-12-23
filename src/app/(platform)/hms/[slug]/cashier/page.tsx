import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, HandCoins, Landmark, Receipt, ReceiptText, UtensilsCrossed, Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsStatTile } from "@/components/hms/dashboard-tiles";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsPill, HmsStatStrip } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { ShiftPanel } from "@/components/hms/cashier/ShiftPanel";
import { getBusinessDate, zonedDayBounds } from "@/lib/hms/business-date";
import { loadCashierDashboard } from "@/lib/hms/cashier/dashboard";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { alertStaleShifts, staleOpenShifts } from "@/lib/hms/cashier/shifts";
import { BUCKET_LABEL } from "@/lib/hms/cashier/shared";

export const metadata: Metadata = { title: "Cashier" };

// Server-side copy of the client `fmt` helper: a "use client" export can't be called from a server component.
const fmt = (amount: number | null | undefined, currency: string) => (amount == null ? "–" : formatPricingAmount(amount, currency));

/** The Cashier's home: my shift, bills waiting to be settled, restaurant and bar bills, today's receipts and what needs attention. */
export default async function CashierHomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier");
  return (
    <HMSLayout slug={slug} requiredSection="cashier">
      <HmsPage wide>
        {page ? <Body slug={slug} page={page} /> : <HmsEmptyState icon={Wallet} meaning="money" title="The Cashier isn't available to you" description="Ask a manager to give your login the Cashier role." />}
      </HmsPage>
    </HMSLayout>
  );
}

async function Body({ slug, page }: { slug: string; page: NonNullable<Awaited<ReturnType<typeof loadCashierPage>>> }) {
  const { auth, currency, settings, sections, roleLabel } = page;
  const info = await getBusinessDate(auth.service, auth.tenant.id);
  const d = await loadCashierDashboard(auth.service, { tenantId: auth.tenant.id, slug, userId: auth.user.id, seesAll: auth.seesAll, canReview: auth.canReview, info, settings });
  // A shift left open past its day: tell the person who opened it (and managers), once a day.
  const { start } = zonedDayBounds(info.businessDate, info.timeZone);
  try {
    await alertStaleShifts(auth.service, auth.tenant.id, await staleOpenShifts(auth.service, auth.tenant.id, start, auth.seesAll ? null : auth.user.id));
  } catch {
    // An alert that can't be sent must never stop the page.
  }
  const base = `/hms/${slug}/cashier`;
  const buckets = (Object.keys(BUCKET_LABEL) as (keyof typeof BUCKET_LABEL)[]).map((k) => ({ key: k, ...d.folios.counts[k] }));

  return (
    <>
      <HmsPageHeader eyebrow={roleLabel} meaning="money" title="Cashier" description={`Business day ${info.businessDate}. Record what guests pay, count the drawer, hand in your day.`} />
      <CashierSubNav slug={slug} sections={sections} />

      <HmsStatStrip label="The cashier at a glance">
        <HmsStatTile icon={Landmark} meaning="money" label="Cash in my drawer" value={d.shift ? fmt(d.shift.cash.expected, currency) : "Closed"} hint={d.shift ? "expected right now" : "open a shift to start"} href={`${base}/shifts`} />
        <HmsStatTile icon={HandCoins} meaning="rooms" label="Bills waiting" value={d.folios.totalWaiting} hint="guests who still owe" href={sections.includes("cashier-folios") ? `${base}/folios` : undefined} />
        <HmsStatTile icon={ReceiptText} meaning="guests" label="My receipts today" value={d.receipts.mine.count} hint={fmt(d.receipts.mine.total, currency)} href={sections.includes("cashier-receipts") ? `${base}/receipts` : undefined} />
        <HmsStatTile icon={UtensilsCrossed} meaning="food" label="Open restaurant bills" value={d.restaurant.available ? d.restaurant.open.length : "–"} hint={d.restaurant.available ? "not yet paid" : "no restaurant set up"} />
      </HmsStatStrip>

      {d.alerts.length > 0 ? (
        <HmsCard title="Needs attention" icon={AlertTriangle} meaning="attention">
          <ul className="space-y-2">
            {d.alerts.map((a) => (
              <li key={a.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-2"><HmsPill tone={a.tone}>{a.title}</HmsPill><span className="text-slate-700">{a.detail}</span></span>
                <Link href={a.href} className="font-medium text-blue-700 underline-offset-2 hover:underline">Open</Link>
              </li>
            ))}
          </ul>
        </HmsCard>
      ) : null}

      <ShiftPanel slug={slug} currency={currency} settings={settings} shift={d.shift} handover={d.handover} suggestedFloat={d.suggestedFloat} compact />

      <div className="grid gap-4 lg:grid-cols-2">
        <HmsCard title="Bills waiting to be settled" icon={Receipt} meaning="rooms" description={`${d.folios.totalWaiting} in all`} actions={sections.includes("cashier-folios") ? <Link href={`${base}/folios`} className="text-sm font-medium text-blue-700 underline-offset-2 hover:underline">Settle bills</Link> : undefined}>
          {d.folios.rows.length === 0 ? (
            <HmsEmptyState bare art="page" meaning="rooms" title="Nothing waiting" description="No guest owes anything at the desk right now." />
          ) : (
            <>
              <ul className="mb-3 grid grid-cols-2 gap-2 text-sm">
                {buckets.map((b) => (
                  <li key={b.key} className="rounded-xl border border-slate-200 p-2">
                    <p className="text-xs text-slate-600">{BUCKET_LABEL[b.key]}</p>
                    <p className="font-semibold text-slate-900">{b.count} · {fmt(b.amount, currency)}</p>
                  </li>
                ))}
              </ul>
              <ul className="divide-y divide-slate-100 text-sm">
                {d.folios.rows.slice(0, 6).map((r) => (
                  <li key={r.reservationId} className="flex items-center justify-between gap-2 py-2">
                    <span className="min-w-0 truncate">{r.guestName}{r.room ? ` · Room ${r.room}` : ""}</span>
                    <span className="font-semibold tabular-nums">{fmt(r.bucket === "city_ledger" ? r.onAccount : r.balance, currency)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </HmsCard>

        <HmsCard title="Restaurant and bar bills" icon={UtensilsCrossed} meaning="food" description={d.restaurant.available ? `${d.restaurant.postedToRoomToday.count} posted to rooms today (${fmt(d.restaurant.postedToRoomToday.amount, currency)})` : undefined}>
          {!d.restaurant.available ? (
            <HmsEmptyState bare icon={UtensilsCrossed} meaning="food" title="No restaurant set up" description="Restaurant and bar bills appear here when the hotel uses the restaurant module." />
          ) : d.restaurant.open.length === 0 ? (
            <HmsEmptyState bare icon={UtensilsCrossed} meaning="food" title="No open bills" description="Every restaurant and bar bill is closed." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {d.restaurant.open.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2 py-2">
                  <span>{b.orderNumber} <span className="text-xs text-slate-600">({b.status.replace(/_/g, " ")})</span></span>
                  <span className="font-semibold tabular-nums">{fmt(b.amount, currency)}</span>
                </li>
              ))}
            </ul>
          )}
        </HmsCard>
      </div>

      <HmsCard title="Today's receipts" icon={Wallet} meaning="guests" description="By how the guest paid. Cancelled receipts are left out.">
        <div className="grid gap-4 sm:grid-cols-2">
          {([["Mine", d.receipts.mine], ["The hotel", d.receipts.hotel]] as const).map(([label, t]) => (
            <div key={label} className="rounded-xl border border-slate-200 p-3 text-sm">
              <p className="mb-1 font-semibold text-slate-900">{label} · {t.count} receipt{t.count === 1 ? "" : "s"}</p>
              <dl className="space-y-0.5">
                <div className="flex justify-between"><dt className="text-slate-600">Cash</dt><dd className="tabular-nums">{fmt(t.cash, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-600">Card machine</dt><dd className="tabular-nums">{fmt(t.pos, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-600">Bank transfer</dt><dd className="tabular-nums">{fmt(t.transfer, currency)}</dd></div>
                <div className="flex justify-between border-t border-slate-100 pt-1 font-bold"><dt>Total</dt><dd className="tabular-nums">{fmt(t.total, currency)}</dd></div>
              </dl>
            </div>
          ))}
        </div>
      </HmsCard>
    </>
  );
}
