import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PrintLabelsButton } from "@/components/hms/outlets/PrintLabelsButton";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { outletForPage } from "@/lib/hms/outlet-access";
import { loadSales } from "@/lib/hms/outlet-till";
import { methodLabel, receiptNo } from "@/lib/hms/outlet-till-rules";
import { formatMoney } from "@/lib/hms/reports/model";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Receipt" };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);

/** A till receipt, narrow like a thermal printer roll, with the outlet's own header and footer. */
export default async function OutletReceiptPage({ params }: { params: Promise<{ slug: string; id: string; saleId: string }> }) {
  const { slug, id, saleId } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  if (!outlet || !tenant) redirect(access.homePath);
  if (!/^[0-9a-f-]{36}$/i.test(saleId)) notFound();
  const [sale] = await loadSales(createServerSupabaseClient(), tenant.id, outlet.id, { saleId });
  if (!sale) notFound();
  const currency = normalizePricingSetup(tenant.pricing_setup).currency;
  const money = (n: number) => formatMoney(n, currency);
  const header = outlet.receiptHeader?.trim() || `${tenant.display_name ?? tenant.name}\n${outlet.name}`;
  const when = new Date(sale.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: await getHotelTimeZone(createServerSupabaseClient(), tenant.id) });
  const change = sale.payments.reduce((t, p) => t + p.changeGiven, 0);

  return (
    <main className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0">
      <style>{`@media print {
  @page { size: 80mm auto; margin: 4mm; }
  body * { visibility: hidden; }
  #outlet-receipt, #outlet-receipt * { visibility: visible; }
  #outlet-receipt { position: absolute; left: 0; top: 0; }
}`}</style>
      <div className="no-print mx-auto mb-4 flex w-[80mm] justify-end">
        <PrintLabelsButton />
      </div>
      <article id="outlet-receipt" className="mx-auto w-[80mm] bg-white p-4 font-mono text-[12px] leading-snug text-black shadow print:shadow-none">
        <header className="whitespace-pre-line text-center font-bold">{header}</header>
        <p className="mt-2 text-center">
          Receipt {receiptNo(sale.number)}
          <br />
          {when}
          {sale.soldByName ? (
            <>
              <br />
              Served by {sale.soldByName}
            </>
          ) : null}
        </p>
        {sale.status === "voided" ? <p className="mt-2 border border-black py-1 text-center font-bold">VOIDED{sale.voidReason ? `: ${sale.voidReason}` : ""}</p> : null}
        <hr className="my-2 border-dashed border-black" />
        <table className="w-full">
          <tbody>
            {sale.lines.map((l, i) => (
              <tr key={i} className="align-top">
                <td className="pr-1">
                  {l.name}
                  <br />
                  <span className="text-[11px]">
                    {fmtQty(l.qty)} x {money(l.unitPrice)}
                  </span>
                </td>
                <td className="text-right">{money(l.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <hr className="my-2 border-dashed border-black" />
        {sale.discount > 0 ? (
          <>
            <Row label="Subtotal" value={money(sale.subtotal)} />
            <Row label="Discount" value={`-${money(sale.discount)}`} />
          </>
        ) : null}
        <Row label="TOTAL" value={money(sale.total)} bold />
        <div className="mt-1">
          {sale.payments.map((p, i) => (
            <Row key={i} label={`${methodLabel(p.method)}${p.guest ? ` (${p.guest})` : ""}`} value={money(p.tendered ?? p.amount)} />
          ))}
          {change > 0 ? <Row label="Change" value={money(change)} /> : null}
        </div>
        {sale.note ? <p className="mt-2">{sale.note}</p> : null}
        <hr className="my-2 border-dashed border-black" />
        {outlet.receiptFooter ? <p className="whitespace-pre-line text-center">{outlet.receiptFooter}</p> : <p className="text-center">Thank you.</p>}
      </article>
    </main>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${bold ? "text-[14px] font-bold" : ""}`}>
      <span>{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}
