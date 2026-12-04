import Link from "next/link";
import { Scale } from "lucide-react";
import { HmsCard, HmsPill } from "@/components/hms/hms-ui";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import type { HotelBalanceRow } from "@/lib/hms/outlet-reports";
import { formatMoney } from "@/lib/hms/reports/model";

/**
 * What the hotel and each separate-books point of sale owe each other (outlets plan 3.5, Phase 10), for Accounts.
 * The full statement and settlements are on the outlet's Books page (owners and admins open it from here).
 */
export function OutletHotelBalancesCard({ slug, rows, currency, canOpen }: { slug: string; rows: HotelBalanceRow[]; currency: string; canOpen: boolean }) {
  if (!rows.length) return null;
  const money = (n: number) => formatMoney(n, currency);
  const net = rows.reduce((t, r) => t + r.net, 0);
  return (
    <HmsCard
      id="outlet-hotel-balances"
      title="Points of sale on separate books"
      description={`Their sales are not hotel revenue. Room charges the hotel collects for them are owed to them; stock the hotel buys for them is owed to the hotel. Net: ${
        net === 0 ? "settled" : net > 0 ? `the hotel owes ${money(net)}` : `the points of sale owe ${money(-net)}`
      }.`}
      icon={Scale}
      meaning="money"
      flush
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-left text-sm text-slate-600">
              <th className="px-5 py-3 font-medium">Point of sale</th>
              <th className="px-5 py-3 text-right font-medium">Hotel owes it</th>
              <th className="px-5 py-3 text-right font-medium">It owes the hotel</th>
              <th className="px-5 py-3 text-right font-medium">Net</th>
              <th className="px-5 py-3 font-medium">Last entry</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.outletId} className="border-b border-slate-100 last:border-0">
                <td className="px-5 py-3">
                  {canOpen ? (
                    <Link href={`${outletHomePath(slug, r.outletId)}/books`} className="font-medium text-slate-900 hover:underline">
                      {r.name}
                    </Link>
                  ) : (
                    <span className="font-medium text-slate-900">{r.name}</span>
                  )}
                  {r.booksMode === "hotel" ? (
                    <div className="mt-0.5">
                      <HmsPill>Back on hotel books</HmsPill>
                    </div>
                  ) : null}
                </td>
                <td className="px-5 py-3 text-right tabular-nums">{money(r.hotelOwesOutlet)}</td>
                <td className="px-5 py-3 text-right tabular-nums">{money(r.outletOwesHotel)}</td>
                <td className={`px-5 py-3 text-right font-semibold tabular-nums ${r.net === 0 ? "text-slate-700" : "text-slate-900"}`}>
                  {r.net === 0 ? "Settled" : r.net > 0 ? `Hotel owes ${money(r.net)}` : `Owes hotel ${money(-r.net)}`}
                </td>
                <td className="px-5 py-3 text-slate-600">{r.lastDate ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </HmsCard>
  );
}
