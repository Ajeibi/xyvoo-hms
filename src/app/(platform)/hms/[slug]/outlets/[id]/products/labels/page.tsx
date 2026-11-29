import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { PrintLabelsButton } from "@/components/hms/outlets/PrintLabelsButton";
import { getHmsAccessContext } from "@/lib/hms/access";
import { asEan13, ean13Bars } from "@/lib/hms/barcode-ean13";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { outletForPage } from "@/lib/hms/outlet-access";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { formatMoney } from "@/lib/hms/reports/model";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Barcode labels" };

/** An EAN-13 drawn as SVG: 95 modules plus quiet zones, guard bars a little longer, digits underneath. */
function Ean13({ code }: { code: string }) {
  const bars = ean13Bars(code);
  const q = 9; // quiet zone, modules
  const w = 95 + q * 2;
  return (
    <svg viewBox={`0 0 ${w} 62`} className="h-16 w-full" role="img" aria-label={`Barcode ${code}`}>
      <rect width={w} height={62} fill="#fff" />
      {bars.map((b) => (
        <rect key={b.x} x={b.x + q} y={0} width={b.w} height={b.guard ? 56 : 50} fill="#000" />
      ))}
      <text x={q - 2} y={60} fontSize={8} textAnchor="end" fontFamily="monospace">
        {code[0]}
      </text>
      <text x={q + 24} y={60} fontSize={8} textAnchor="middle" fontFamily="monospace">
        {code.slice(1, 7)}
      </text>
      <text x={q + 71} y={60} fontSize={8} textAnchor="middle" fontFamily="monospace">
        {code.slice(7)}
      </text>
    </svg>
  );
}

/** Printable barcode labels for the products picked on the Products page (`?ids=a,b,c&copies=1`). */
export default async function OutletLabelsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  if (!outlet || !tenant) redirect(access.homePath);

  const ids = new Set(String(sp.ids ?? "").split(",").filter(Boolean));
  const copies = Math.min(Math.max(Number(sp.copies) || 1, 1), 50);
  const { products } = await listOutletCatalog(createServerSupabaseClient(), tenant.id, outlet.id);
  const picked = products.filter((p) => ids.has(p.id));
  const currency = normalizePricingSetup(tenant.pricing_setup).currency;
  const labels = picked.flatMap((p) => Array.from({ length: copies }, (_, i) => ({ p, key: `${p.id}-${i}` })));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <style>{`@media print {
  body * { visibility: hidden; }
  #outlet-labels, #outlet-labels * { visibility: visible; }
  #outlet-labels { position: absolute; left: 0; top: 0; width: 100%; }
  @page { margin: 8mm; }
}`}</style>
        <div className="print:hidden">
          <HmsPageHeader
            eyebrow={outlet.name}
            meaning="stock"
            title="Barcode labels"
            description={`${picked.length} product${picked.length === 1 ? "" : "s"}, ${copies} label${copies === 1 ? "" : "s"} each. Add &copies=3 to the address for more of each.`}
            actions={<PrintLabelsButton />}
          />
        </div>
        <div id="outlet-labels" className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
          {labels.map(({ p, key }) => {
            const ean = asEan13(p.barcode);
            return (
              <div key={key} className="break-inside-avoid rounded border border-slate-300 bg-white p-2 text-center text-black">
                <p className="truncate text-xs font-semibold">{p.name}</p>
                {ean ? (
                  <Ean13 code={ean} />
                ) : p.barcode ? (
                  <p className="py-4 font-mono text-sm">{p.barcode}</p>
                ) : (
                  <p className="py-4 text-xs">No barcode</p>
                )}
                {p.kind !== "consumable" ? <p className="text-sm font-bold">{formatMoney(p.sellPrice, currency)}</p> : null}
              </div>
            );
          })}
        </div>
        {picked.some((p) => p.barcode && !asEan13(p.barcode)) ? (
          <p className="mt-3 text-sm text-slate-600 print:hidden">
            Codes that aren&apos;t EAN-13 or UPC print as text only. Give those products an in-store barcode to print bars.
          </p>
        ) : null}
      </HmsPage>
    </HMSLayout>
  );
}
