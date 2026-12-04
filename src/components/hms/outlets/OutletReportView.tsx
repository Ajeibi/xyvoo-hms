import Link from "next/link";
import { AlertTriangle, Ban, ChartNoAxesColumn, ClipboardCheck, Clock, CreditCard, Package, Receipt, Tag, TrendingUp, Users, Wallet } from "lucide-react";
import { HmsCard, HmsEmptyState, HmsPill, HmsStatStrip, HmsStatTile, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import type { FnbReport, RetailReport } from "@/lib/hms/outlet-reports";
import { MOVEMENT_LABELS, type MovementType } from "@/lib/hms/outlet-stock-rules";
import { formatMoney } from "@/lib/hms/reports/model";

/*
 * The Reports page body of a point of sale (outlets plan, Phase 10). Display only: the page loads the report.
 * Bar / food outlets get the sales part (from their F&B orders); shops and services also get stock.
 */

const TH = "px-4 py-2.5 font-medium";
const TD = "px-4 py-2.5";
const NUM = "px-4 py-2.5 text-right tabular-nums";
const qty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });

function Table({ head, children, right = [] }: { head: string[]; children: React.ReactNode; right?: number[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-left text-sm text-slate-600">
            {head.map((h, i) => (
              <th key={h} className={`${TH} ${right.includes(i) ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-slate-100 [&>tr:last-child]:border-0">{children}</tbody>
      </table>
    </div>
  );
}

const Empty = ({ title, text }: { title: string; text: string }) => <HmsEmptyState bare art="box" meaning="money" title={title} description={text} />;

export function ReportPeriodForm({ action, from, to, today, yesterday, weekAgo, monthStart }: { action: string; from: string; to: string; today: string; yesterday: string; weekAgo: string; monthStart: string }) {
  const quick = [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: yesterday, to: yesterday },
    { label: "Last 7 days", from: weekAgo, to: today },
    { label: "This month", from: monthStart, to: today },
  ];
  return (
    <form method="get" action={action} className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-sm print:hidden">
      <div>
        <label htmlFor="report-from" className="mb-1 block text-sm font-medium text-slate-800">
          From
        </label>
        <input id="report-from" type="date" name="from" defaultValue={from} max={today} className={hmsInput} />
      </div>
      <div>
        <label htmlFor="report-to" className="mb-1 block text-sm font-medium text-slate-800">
          To
        </label>
        <input id="report-to" type="date" name="to" defaultValue={to} max={today} className={hmsInput} />
      </div>
      <button type="submit" className={hmsButton.primary}>
        Show
      </button>
      <div className="flex flex-wrap gap-2">
        {quick.map((q) => {
          const active = q.from === from && q.to === to;
          return (
            <Link
              key={q.label}
              href={`${action}?from=${q.from}&to=${q.to}`}
              aria-current={active ? "true" : undefined}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium ${active ? "border-teal-600 bg-teal-50 text-teal-900" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
            >
              {q.label}
            </Link>
          );
        })}
      </div>
    </form>
  );
}

export function OutletReportView({ report, currency, base }: { report: RetailReport | FnbReport; currency: string; base: string }) {
  const money = (n: number) => formatMoney(n, currency);
  const s = report.sales;
  const t = s.totals;
  const retail = report.kind === "retail" ? report : null;
  const multiDay = report.from !== report.to;

  return (
    <div className="space-y-6">
      <HmsStatStrip label="Sales for the period">
        <HmsStatTile icon={Receipt} label="Sales" value={money(t.net)} hint={`${t.sales} sale${t.sales === 1 ? "" : "s"}${t.discounts ? ` · ${money(t.discounts)} off in discounts` : ""}`} meaning="money" />
        <HmsStatTile icon={ChartNoAxesColumn} label="Average sale" value={t.sales ? money(t.average) : "—"} meaning="money" />
        {retail ? (
          <HmsStatTile
            icon={TrendingUp}
            label="Gross profit"
            value={money(t.profit)}
            hint={t.margin == null ? "No sales" : `${t.margin}% of sales · cost ${money(t.cost)}`}
            meaning="money"
          />
        ) : (
          <HmsStatTile icon={Users} label="Served by" value={String(s.byStaff.length)} hint="People who took payment" meaning="team" />
        )}
        <HmsStatTile
          icon={Ban}
          label="Voided"
          value={String(t.voided)}
          hint={t.voided ? `${money(t.voidedValue)} not counted in sales` : "None"}
          meaning="attention"
          status={t.voided ? "warning" : undefined}
          statusText={t.voided ? "Sales voided" : undefined}
        />
      </HmsStatStrip>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <HmsCard title="By payment method" description="Money recorded at the till. Charge to room is collected by the hotel at checkout." icon={CreditCard} meaning="money" flush>
          {s.byMethod.length === 0 ? (
            <Empty title="No payments" text="Nothing was sold in this period." />
          ) : (
            <Table head={["Method", "Payments", "Amount"]} right={[1, 2]}>
              {s.byMethod.map((m) => (
                <tr key={m.method}>
                  <td className={`${TD} font-medium text-slate-900`}>{m.label}</td>
                  <td className={NUM}>{m.count}</td>
                  <td className={`${NUM} font-semibold text-slate-900`}>{money(m.amount)}</td>
                </tr>
              ))}
            </Table>
          )}
        </HmsCard>

        <HmsCard title="By staff" description="Who made each sale" icon={Users} meaning="team" flush>
          {s.byStaff.length === 0 ? (
            <Empty title="No sales" text="Nothing was sold in this period." />
          ) : (
            <Table head={["Staff", "Sales", "Amount"]} right={[1, 2]}>
              {s.byStaff.map((r) => (
                <tr key={r.name}>
                  <td className={`${TD} font-medium text-slate-900`}>{r.name}</td>
                  <td className={NUM}>{r.sales}</td>
                  <td className={`${NUM} font-semibold text-slate-900`}>{money(r.total)}</td>
                </tr>
              ))}
            </Table>
          )}
        </HmsCard>
      </div>

      <HmsCard title="By shift" description={retail ? "Each shift's sales and how its cash count came out" : "Each till's sales and how its cash count came out"} icon={Clock} meaning="team" flush>
        {s.byShift.length === 0 ? (
          <Empty title="No shifts" text="No shift took a sale in this period." />
        ) : (
          <Table head={["Opened", "By", "Closed", "Sales", "Amount", "Cash count"]} right={[3, 4, 5]}>
            {s.byShift.map((r) => (
              <tr key={r.id}>
                <td className={TD}>{when(r.openedAt)}</td>
                <td className={TD}>{r.openedByName ?? "—"}</td>
                <td className={TD}>{r.status === "open" ? <HmsPill tone="green">Still open</HmsPill> : r.closedAt ? when(r.closedAt) : "—"}</td>
                <td className={NUM}>{r.sales}</td>
                <td className={`${NUM} font-semibold text-slate-900`}>{money(r.total)}</td>
                <td className={`${NUM} ${r.overShort != null && r.overShort < 0 ? "font-semibold text-rose-700" : ""}`}>
                  {r.overShort == null ? "—" : r.overShort === 0 ? "Matched" : `${r.overShort > 0 ? "Over" : "Short"} ${money(Math.abs(r.overShort))}`}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </HmsCard>

      {multiDay ? (
        <HmsCard title="By day" icon={ChartNoAxesColumn} meaning="money" flush>
          {s.byDay.length === 0 ? (
            <Empty title="No sales" text="Nothing was sold in this period." />
          ) : (
            <Table head={["Day", "Sales", "Amount"]} right={[1, 2]}>
              {s.byDay.map((r) => (
                <tr key={r.date}>
                  <td className={TD}>{day(r.date)}</td>
                  <td className={NUM}>{r.sales}</td>
                  <td className={`${NUM} font-semibold text-slate-900`}>{money(r.total)}</td>
                </tr>
              ))}
            </Table>
          )}
        </HmsCard>
      ) : null}

      <HmsCard
        title="By item"
        description={retail ? "Amounts before any discount on the whole sale; cost at the moment of sale" : "Amounts as priced on the bill"}
        icon={Tag}
        meaning="money"
        flush
      >
        {s.byItem.length === 0 ? (
          <Empty title="No items sold" text="Nothing was sold in this period." />
        ) : retail ? (
          <Table head={["Item", "Qty", "Sales", "Cost", "Profit"]} right={[1, 2, 3, 4]}>
            {s.byItem.map((r) => (
              <tr key={r.productId}>
                <td className={`${TD} font-medium text-slate-900`}>{r.name}</td>
                <td className={NUM}>{qty(r.qty)}</td>
                <td className={`${NUM} font-semibold text-slate-900`}>{money(r.revenue)}</td>
                <td className={NUM}>{money(r.cost)}</td>
                <td className={`${NUM} ${r.profit < 0 ? "text-rose-700" : ""}`}>{money(r.profit)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Table head={["Item", "Qty", "Sales"]} right={[1, 2]}>
            {s.byItem.map((r) => (
              <tr key={r.productId}>
                <td className={`${TD} font-medium text-slate-900`}>{r.name}</td>
                <td className={NUM}>{qty(r.qty)}</td>
                <td className={`${NUM} font-semibold text-slate-900`}>{money(r.revenue)}</td>
              </tr>
            ))}
          </Table>
        )}
      </HmsCard>

      {retail ? <RetailStock report={retail} money={money} base={base} /> : null}
    </div>
  );
}

function RetailStock({ report, money, base }: { report: RetailReport; money: (n: number) => string; base: string }) {
  const types = report.movement.totals.map((t) => t.type);
  const cover = (report.cover?.rows ?? []).filter((r) => r.daysOfCover != null || r.onHand <= 0).sort((a, b) => (a.daysOfCover ?? -1) - (b.daysOfCover ?? -1)).slice(0, 12);
  return (
    <>
      <HmsStatStrip label="Stock" columns={3}>
        <HmsStatTile icon={Wallet} label="Stock value now" value={money(report.stock.value)} hint="On the shelf, at average cost" meaning="money" href={`${base}/stock`} />
        <HmsStatTile icon={Package} label="Products stocked" value={String(report.stock.products)} meaning="stock" href={`${base}/stock`} />
        <HmsStatTile
          icon={AlertTriangle}
          label="Below zero"
          value={String(report.stock.belowZero)}
          hint="Used up more than was recorded in"
          meaning="attention"
          status={report.stock.belowZero ? "warning" : undefined}
        />
      </HmsStatStrip>

      <HmsCard title="Stock movement" description="What came in and went out in the period. Out is shown as minus." icon={Package} meaning="stock" flush>
        {report.movement.rows.length === 0 ? (
          <Empty title="No movement" text="No stock came in or went out in this period." />
        ) : (
          <>
            <Table head={["Product", ...types.map((t) => MOVEMENT_LABELS[t]), "Net", "Net value"]} right={types.map((_, i) => i + 1).concat([types.length + 1, types.length + 2])}>
              {report.movement.rows.map((r) => (
                <tr key={r.productId}>
                  <td className={`${TD} font-medium text-slate-900`}>
                    {r.name} <span className="text-xs font-normal text-slate-500">{r.unit}</span>
                  </td>
                  {types.map((t: MovementType) => (
                    <td key={t} className={NUM}>
                      {r.byType[t] == null ? "" : qty(r.byType[t]!)}
                    </td>
                  ))}
                  <td className={`${NUM} font-semibold text-slate-900`}>{qty(r.net)}</td>
                  <td className={NUM}>{money(r.netValue)}</td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-semibold text-slate-900">
                <td className={TD}>Value at cost</td>
                {report.movement.totals.map((t) => (
                  <td key={t.type} className={NUM}>
                    {money(t.value)}
                  </td>
                ))}
                <td className={NUM} />
                <td className={NUM}>{money(report.movement.totals.reduce((a, t) => a + t.value, 0))}</td>
              </tr>
            </Table>
          </>
        )}
      </HmsCard>

      <HmsCard title="Count variance" description="Stock counts approved in the period: what was counted against what the system expected" icon={ClipboardCheck} meaning="attention" flush>
        {report.counts.length === 0 ? (
          <Empty title="No counts approved" text="No stock count was approved in this period." />
        ) : (
          <div className="divide-y divide-slate-100">
            {report.counts.map((c) => (
              <div key={c.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <p className="text-sm font-medium text-slate-900">
                    {when(c.approvedAt)}
                    {c.scope ? ` · ${c.scope}` : ""}
                    {c.approvedByName ? <span className="font-normal text-slate-600"> · approved by {c.approvedByName}</span> : null}
                  </p>
                  <HmsPill tone={c.varianceValue < 0 ? "red" : c.varianceValue > 0 ? "amber" : "green"}>{c.varianceValue === 0 ? "No difference" : `${c.varianceValue > 0 ? "+" : ""}${money(c.varianceValue)}`}</HmsPill>
                </div>
                {c.lines.length ? (
                  <Table head={["Product", "Expected", "Counted", "Difference", "Value"]} right={[1, 2, 3, 4]}>
                    {c.lines.map((l) => (
                      <tr key={l.productId}>
                        <td className={TD}>{l.name}</td>
                        <td className={NUM}>{qty(l.expected)}</td>
                        <td className={NUM}>{qty(l.counted)}</td>
                        <td className={`${NUM} ${l.diff < 0 ? "text-rose-700" : ""}`}>{l.diff > 0 ? `+${qty(l.diff)}` : qty(l.diff)}</td>
                        <td className={NUM}>{money(l.value)}</td>
                      </tr>
                    ))}
                  </Table>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </HmsCard>

      <HmsCard
        title="Days of cover"
        description={report.cover ? `How long stock lasts at the rate of the last ${report.cover.window} days (as of today, not the period)` : "Not available yet"}
        icon={Clock}
        meaning="stock"
        flush
        actions={
          <Link href={`${base}/reorder`} className={`${hmsButton.small} print:hidden`}>
            Open Reorder
          </Link>
        }
      >
        {cover.length === 0 ? (
          <Empty title="Nothing to show" text="No product has sold or been used up recently." />
        ) : (
          <Table head={["Product", "On hand", "Used a day", "Days of cover", "Runs out"]} right={[1, 2, 3]}>
            {cover.map((r) => (
              <tr key={r.productId}>
                <td className={`${TD} font-medium text-slate-900`}>
                  {r.name} {r.below ? <HmsPill tone="red">Reorder</HmsPill> : null}
                </td>
                <td className={NUM}>{qty(r.onHand)}</td>
                <td className={NUM}>{qty(r.avgDaily)}</td>
                <td className={`${NUM} font-semibold ${r.below ? "text-rose-700" : "text-slate-900"}`}>{r.daysOfCover == null ? (r.onHand <= 0 ? "Out" : "—") : qty(r.daysOfCover)}</td>
                <td className={TD}>{r.stockOutDate ? day(r.stockOutDate) : "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </HmsCard>
    </>
  );
}
