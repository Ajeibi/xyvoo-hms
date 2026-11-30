import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletPurchasesClient } from "@/components/hms/outlets/OutletPurchasesClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { listPurchases, listSuppliers, stockAvailable } from "@/lib/hms/outlet-stock";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Deliveries" };

/** Deliveries, orders and suppliers of a point of sale (outlets plan, Phase 3). */
export default async function OutletPurchasesPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const [catalog, suppliers, purchases] = available
    ? await Promise.all([listOutletCatalog(service, tenant.id, outlet.id), listSuppliers(service, tenant.id, outlet.id), listPurchases(service, tenant.id, outlet.id)])
    : [null, [], []];
  const products = (catalog?.products ?? [])
    .filter((p) => p.active && p.kind !== "service")
    .map((p) => ({ id: p.id, name: p.name, barcode: p.barcode, sku: p.sku, avgCost: p.avgCost, unit: p.unit }));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Deliveries" description="What arrives from suppliers goes on this point of sale's own shelf, at the price paid." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletPurchasesClient
            slug={slug}
            outletId={outlet.id}
            canManage={canManage}
            paused={paused}
            hotelBuys={outlet.buyingMode === "hotel"}
            currency={currency}
            products={products}
            initialSuppliers={suppliers}
            initialPurchases={purchases}
          />
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
