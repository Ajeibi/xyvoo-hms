import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, Ban, Banknote, ChartNoAxesColumn, ClipboardCheck, Clock, NotebookPen, Package, PackagePlus, Receipt, Scale, ShoppingCart, Store, Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsStatTile } from "@/components/hms/dashboard-tiles";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsPill, HmsStatStrip, HmsWarning, hmsButton } from "@/components/hms/hms-ui";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { getHotelTimeZone, postingDate } from "@/lib/hms/business-date";
import { loadOutletsDay } from "@/lib/hms/outlet-reports";
import { linkFbOutlet } from "@/lib/hms/outlet-fb-link";
import { outletHomePath, templateLabel } from "@/lib/hms/outlet-keys";
import { loadStock, stockAvailable } from "@/lib/hms/outlet-stock";
import { loadSales, loadShiftSummaries, tillAvailable } from "@/lib/hms/outlet-till";
import { methodLabel, receiptNo } from "@/lib/hms/outlet-till-rules";
import { formatMoney } from "@/lib/hms/reports/model";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Point of sale" };

const TH = "px-5 py-3 font-medium";
const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);

/** A point of sale's dashboard: the shift, today's takings, stock that needs attention and the latest sales. */
export default async function OutletHomePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  // Not theirs, not this hotel's, or (for staff) paused: back to their own home.
  if (!outlet || !tenant) redirect(access.homePath);
  const base = outletHomePath(slug, outlet.id);
  const timeZone = await getHotelTimeZone(createServerSupabaseClient(), tenant.id);
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
  const paused = outlet.status === "paused";
  const pausedWarning = paused ? (
    <HmsWarning title="Paused">Nothing can be sold or bought here until an owner or admin switches it back on. Its records are kept.</HmsWarning>
  ) : null;
  const reportLinks = (
    <>
      {canManageOutlet(access) ? (
        <Link href={`${base}/reports`} className={hmsButton.secondary}>
          <ChartNoAxesColumn className="h-4 w-4" aria-hidden />
          Reports
        </Link>
      ) : null}
      <Link href={`${base}/log`} className={hmsButton.secondary}>
        <NotebookPen className="h-4 w-4" aria-hidden />
        Daily log
      </Link>
    </>
  );
  const settingsLink = access.isOwnerOrAdmin ? (
    <Link href={`/hms/${slug}/settings/outlets`} className={hmsButton.secondary}>
      Settings
    </Link>
  ) : null;

  if (outlet.template === "fnb") {
    // Its own F&B outlet (made now for a point of sale created before Phase 9): its POS, orders, menu and cash-up.
    const fbService = createServerSupabaseClient();
    const linked = await linkFbOutlet(fbService, tenant.id, outlet);
    const fbMoney = (n: number) => formatMoney(n, normalizePricingSetup(tenant.pricing_setup).currency);
    const fbDate = await postingDate(fbService, tenant.id);
    const [fbToday] = await loadOutletsDay(fbService, tenant.id, fbDate, [linked]).catch(() => []);
    return (
      <HMSLayout slug={slug} requiredSection="outlet">
        <HmsPage wide>
          <HmsPageHeader
            eyebrow={templateLabel(outlet.template)}
            meaning="food"
            title={outlet.name}
            description="Runs on the restaurant and bar system, on its own menu: its POS, open orders and cash-up are only its own."
            actions={
              <>
                {paused ? null : (
                  <Link href={`${base}/pos`} className={hmsButton.primary}>
                    <ShoppingCart className="h-4 w-4" aria-hidden />
                    Open POS
                  </Link>
                )}
                <Link href={`${base}/orders`} className={hmsButton.secondary}>
                  <Receipt className="h-4 w-4" aria-hidden />
                  Open orders
                </Link>
                {reportLinks}
                {settingsLink}
              </>
            }
          />
          <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
          {pausedWarning}
          {fbToday ? (
            <HmsStatStrip label={`${outlet.name} today`} columns={3}>
              <HmsStatTile icon={Receipt} label="Sales today" value={fbMoney(fbToday.total)} hint={`${fbToday.sales} bill${fbToday.sales === 1 ? "" : "s"} closed`} meaning="money" href={`${base}/reports`} />
              <HmsStatTile icon={Clock} label="Till" value={fbToday.shiftOpen ? "Open" : "Closed"} meaning="team" href={`${base}/cash-up`} />
              <HmsStatTile
                icon={Banknote}
                label="Cash today"
                value={fbMoney(fbToday.byMethod.cash ?? 0)}
                hint={`POS ${fbMoney(fbToday.byMethod.pos ?? 0)} · room ${fbMoney(fbToday.byMethod.room ?? 0)}`}
                meaning="money"
              />
            </HmsStatStrip>
          ) : null}
        </HmsPage>
      </HMSLayout>
    );
  }

  const service = createServerSupabaseClient();
  const currency = normalizePricingSetup(tenant.pricing_setup).currency;
  const money = (n: number) => formatMoney(n, currency);
  const [tillOn, stockOn] = await Promise.all([tillAvailable(service), stockAvailable(service)]);
  const [stock, shifts, sales] = await Promise.all([
    stockOn ? loadStock(service, tenant.id, outlet.id) : Promise.resolve([]),
    tillOn ? loadShiftSummaries(service, tenant.id, outlet.id, 10) : Promise.resolve([]),
    tillOn ? loadSales(service, tenant.id, outlet.id, { limit: 8 }) : Promise.resolve([]),
  ]);

  const active = stock.filter((s) => s.active);
  const lowStock = active.filter((s) => s.reorderPoint != null && s.onHand <= s.reorderPoint);
  const stockValue = active.reduce((t, s) => t + (s.onHand > 0 ? s.onHand * s.avgCost : 0), 0);
  const open = shifts.find((s) => s.status === "open") ?? null;
  const lastClosed = shifts.find((s) => s.status === "closed") ?? null;
  const short = lastClosed?.overShort != null && lastClosed.overShort < 0;

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={templateLabel(outlet.template)}
          meaning="stock"
          title={outlet.name}
          description={
            outlet.template === "service"
              ? "Its price list, till, shifts and the stock it uses, separate from the hotel store."
              : "Its own products, stock, deliveries, till and shifts, separate from the hotel store."
          }
          actions={
            <>
              <Link href={`${base}/till`} className={hmsButton.primary}>
                <ShoppingCart className="h-4 w-4" aria-hidden />
                Open till
              </Link>
              <Link href={`${base}/purchases`} className={hmsButton.secondary}>
                <PackagePlus className="h-4 w-4" aria-hidden />
                Receive delivery
              </Link>
              <Link href={`${base}/counts`} className={hmsButton.secondary}>
                <ClipboardCheck className="h-4 w-4" aria-hidden />
                Count stock
              </Link>
              {reportLinks}
              {settingsLink}
            </>
          }
        />

        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />

        {pausedWarning}

        <HmsStatStrip label={`${outlet.name} at a glance`}>
          <HmsStatTile
            icon={Clock}
            label="Shift"
            value={open ? "Open" : "Closed"}
            hint={open ? `Since ${time(open.openedAt)}${open.openedByName ? ` · ${open.openedByName}` : ""}` : "Open one from the till to start selling"}
            meaning="team"
            href={`${base}/shifts`}
          />
          <HmsStatTile
            icon={Receipt}
            label="Sales this shift"
            value={open ? money(open.total) : "—"}
            hint={open ? `${open.sales} sale${open.sales === 1 ? "" : "s"}` : "No shift open"}
            meaning="money"
            href={`${base}/till`}
          />
          <HmsStatTile
            icon={Banknote}
            label="Cash in the drawer"
            value={open ? money(open.cashInDrawer) : "—"}
            hint={open ? `Float ${money(open.openingFloat)} plus cash taken` : "Counted when a shift closes"}
            meaning="money"
          />
          <HmsStatTile
            icon={Scale}
            label="Last shift count"
            value={!lastClosed ? "None yet" : !lastClosed.overShort ? "Matched" : `${lastClosed.overShort > 0 ? "Over" : "Short"} ${money(Math.abs(lastClosed.overShort))}`}
            hint={lastClosed?.closedAt ? `Closed ${when(lastClosed.closedAt)}${lastClosed.closedByName ? ` · ${lastClosed.closedByName}` : ""}` : undefined}
            meaning="attention"
            status={short ? "warning" : undefined}
            statusText={short ? "Cash was short" : undefined}
            href={`${base}/shifts`}
          />
          <HmsStatTile icon={Package} label="Products on sale" value={active.length.toLocaleString()} meaning="stock" href={`${base}/products`} />
          <HmsStatTile
            icon={AlertTriangle}
            label="Running low"
            value={lowStock.length.toLocaleString()}
            hint="At or below the reorder point"
            meaning="attention"
            status={lowStock.length > 0 ? "warning" : undefined}
            href={`${base}/stock`}
          />
          <HmsStatTile icon={Wallet} label="Stock value" value={money(stockValue)} hint="On the shelf, at cost" meaning="money" href={`${base}/stock`} />
          <HmsStatTile
            icon={Ban}
            label="Voided this shift"
            value={open ? open.voided.toLocaleString() : "—"}
            hint="Each void is in Activity, with the reason"
            meaning="attention"
            status={open && open.voided > 0 ? "warning" : undefined}
            statusText={open && open.voided > 0 ? "Sales voided" : undefined}
          />
        </HmsStatStrip>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <HmsCard title="Latest sales" description="The last few sales at this till" icon={Receipt} meaning="money" flush>
            {sales.length === 0 ? (
              <HmsEmptyState bare art="box" meaning="money" title="No sales yet" description="Sales show here as soon as the till takes one." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-sm text-slate-600">
                      <th className={TH}>Receipt</th>
                      <th className={TH}>Paid by</th>
                      <th className={`${TH} text-right`}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.map((s) => (
                      <tr key={s.id} className="border-b border-slate-100 last:border-0">
                        <td className="px-5 py-3">
                          <Link href={`${base}/till/receipt/${s.id}`} className="font-medium text-slate-900 hover:underline">
                            {receiptNo(s.number)}
                          </Link>
                          <div className="text-xs text-slate-600">
                            {when(s.createdAt)}
                            {s.soldByName ? ` · ${s.soldByName}` : ""}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-slate-700">
                          {s.status === "voided" ? <HmsPill tone="red">Voided</HmsPill> : [...new Set(s.payments.map((p) => methodLabel(p.method)))].join(", ")}
                        </td>
                        <td className={`px-5 py-3 text-right font-semibold tabular-nums ${s.status === "voided" ? "text-slate-400 line-through" : "text-slate-900"}`}>{money(s.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </HmsCard>

          <HmsCard
            title="Running low"
            description={`${lowStock.length} product${lowStock.length === 1 ? "" : "s"} at or below the reorder point`}
            icon={AlertTriangle}
            meaning="attention"
            flush
          >
            {lowStock.length === 0 ? (
              <HmsEmptyState bare art="box" meaning="stock" title="Nothing is running low" description="Every product is above its reorder point." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-sm text-slate-600">
                      <th className={TH}>Product</th>
                      <th className={`${TH} text-right`}>On hand</th>
                      <th className={`${TH} text-right`}>Reorder point</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lowStock.slice(0, 10).map((s) => (
                      <tr key={s.productId} className="border-b border-slate-100 last:border-0">
                        <td className="px-5 py-3 font-medium text-slate-900">{s.name}</td>
                        <td className="px-5 py-3 text-right font-semibold tabular-nums text-rose-700">
                          {fmtQty(s.onHand)} {s.unit}
                        </td>
                        <td className="px-5 py-3 text-right tabular-nums text-slate-700">{fmtQty(s.reorderPoint ?? 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </HmsCard>
        </div>

        <HmsCard title="How it runs" icon={Store} meaning="neutral">
          <div className="flex flex-wrap gap-2">
            <HmsPill tone={paused ? "amber" : "green"}>{paused ? "Paused" : "Open for sale"}</HmsPill>
            <HmsPill>{outlet.buyingMode === "own" ? "Buys from its own suppliers" : "Hotel purchasing buys for it"}</HmsPill>
            <HmsPill>
              {outlet.booksMode === "hotel" ? "Money goes into the hotel's books" : "Keeps separate books"}
              {outlet.booksModeFrom ? ` (from ${outlet.booksModeFrom})` : ""}
            </HmsPill>
            <HmsPill>Its own login, like any department</HmsPill>
          </div>
        </HmsCard>
      </HmsPage>
    </HMSLayout>
  );
}
