import Link from "next/link";
import { Store } from "lucide-react";
import { HmsCard, HmsPill, hmsButton } from "@/components/hms/hms-ui";
import { outletDayTotals, type OutletDayRow } from "@/lib/hms/outlet-report-rules";
import { outletHomePath, templateLabel } from "@/lib/hms/outlet-keys";
import { methodLabel } from "@/lib/hms/outlet-till-rules";
import { formatMoney } from "@/lib/hms/reports/model";

/**
 * Today's sales at each point of sale (outlets plan, Phase 10), for the hotel dashboard. Separate-books outlets are
 * listed but marked: their sales are not hotel revenue.
 */
export function OutletsTodayCard({ slug, date, rows, currency, linkAll = true }: { slug: string; date: string; rows: OutletDayRow[]; currency: string; linkAll?: boolean }) {
  if (!rows.length) return null;
  const money = (n: number) => formatMoney(n, currency);
  const t = outletDayTotals(rows);
  const methods = Object.entries(t.byMethod).sort((a, b) => b[1] - a[1]);
  return (
    <HmsCard
      title="Points of sale today"
      description={`Sales on ${date}: ${money(t.total)} from ${t.sales} sale${t.sales === 1 ? "" : "s"}${t.separateBooks ? `, of which ${money(t.separateBooks)} is on separate books (not hotel revenue)` : ""}`}
      icon={Store}
      meaning="stock"
      flush
      actions={
        linkAll ? (
          <Link href={`/hms/${slug}/outlets`} className={hmsButton.small}>
            All points of sale
          </Link>
        ) : null
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-left text-sm text-slate-600">
              <th className="px-5 py-3 font-medium">Point of sale</th>
              <th className="px-5 py-3 font-medium">Till</th>
              <th className="px-5 py-3 text-right font-medium">Sales</th>
              <th className="px-5 py-3 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.outletId} className="border-b border-slate-100 last:border-0">
                <td className="px-5 py-3">
                  <Link href={`${outletHomePath(slug, r.outletId)}/reports`} className="font-medium text-slate-900 hover:underline">
                    {r.name}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap gap-1 text-xs text-slate-600">
                    {templateLabel(r.template)}
                    {r.books === "separate" ? <HmsPill tone="amber">Separate books</HmsPill> : null}
                    {r.status === "paused" ? <HmsPill tone="amber">Paused</HmsPill> : null}
                  </div>
                </td>
                <td className="px-5 py-3">{r.shiftOpen ? <HmsPill tone="green">Open</HmsPill> : <span className="text-slate-500">Closed</span>}</td>
                <td className="px-5 py-3 text-right tabular-nums">{r.sales}</td>
                <td className="px-5 py-3 text-right font-semibold tabular-nums text-slate-900">{money(r.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {methods.length ? (
        <p className="border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
          {methods.map(([m, a]) => `${methodLabel(m)} ${money(a)}`).join(" · ")}
        </p>
      ) : null}
    </HmsCard>
  );
}
