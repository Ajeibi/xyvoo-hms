import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletPurchasesClient } from "@/components/hms/outlets/OutletPurchasesClient";
import { OutletHotelRequestsClient } from "@/components/hms/outlets/OutletHotelRequestsClient";
import { HOTEL_PURCHASING_NOT_RUN, hotelPurchasingAvailable, listOutletRequests } from "@/lib/hms/outlet-hotel-purchasing";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { loadCover } from "@/lib/hms/outlet-cover";
import { listPurchases, listSuppliers, stockAvailable } from "@/lib/hms/outlet-stock";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Deliveries" };

/** Deliveries, orders and suppliers of a point of sale (outlets plan, Phase 3). */
export default async function OutletPurchasesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, id } = await params;
  const suggest = (await searchParams).suggest;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const [catalog, suppliers, purchases] = available
    ? await Promise.all([listOutletCatalog(service, tenant.id, outlet.id), listSuppliers(service, tenant.id, outlet.id), listPurchases(service, tenant.id, outlet.id)])
    : [null, [], []];
  const products = (catalog?.products ?? [])
    .filter((p) => p.active && p.kind !== "service")
    .map((p) => ({ id: p.id, name: p.name, barcode: p.barcode, sku: p.sku, avgCost: p.avgCost, unit: p.unit }));
  // "Open as a new order" on the Reorder page: ?suggest=<supplier id> or ?suggest=none (outlets plan, Phase 7).
  let initialDraft: { supplierId: string | null; lines: { productId: string; qty: number; unitCost: number }[] } | null = null;
  if (available && typeof suggest === "string" && suggest) {
    const wanted = suggest === "none" ? null : suggest;
    const order = (await loadCover(service, tenant.id, outlet)).orders.find((o) => o.supplierId === wanted);
    if (order) initialDraft = { supplierId: suppliers.some((s) => s.id === order.supplierId && s.active) ? order.supplierId : null, lines: order.lines };
  }
  // Hotel purchasing (outlets plan, Phase 6): requests to the hotel's purchasing team, null until that update has run.
  const hotelBuys = outlet.buyingMode === "hotel";
  const requests = available && hotelBuys && (await hotelPurchasingAvailable(service)) ? await listOutletRequests(service, tenant.id, outlet.id) : null;

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Deliveries" description="What arrives from suppliers goes on this point of sale's own shelf, at the price paid." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available && hotelBuys ? (
          requests ? (
            <div className="mb-6">
              <OutletHotelRequestsClient
                slug={slug}
                outletId={outlet.id}
                canManage={canManage}
                paused={paused}
                products={products.map((p) => ({ id: p.id, name: p.name, barcode: p.barcode, sku: p.sku, unit: p.unit }))}
                initialRequests={requests}
              />
            </div>
          ) : (
            <div className="mb-6">
              <HmsAlert message={HOTEL_PURCHASING_NOT_RUN} />
            </div>
          )
        ) : null}
        {available ? (
          <OutletPurchasesClient
            slug={slug}
            outletId={outlet.id}
            canManage={canManage}
            paused={paused}
            hotelBuys={hotelBuys}
            currency={currency}
            products={products}
            initialSuppliers={suppliers}
            initialPurchases={purchases}
            initialDraft={initialDraft}
          />
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
