import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletCountsClient } from "@/components/hms/outlets/OutletCountsClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { listCounts, stockAvailable } from "@/lib/hms/outlet-stock";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Stock counts" };

/** Stock counts of a point of sale (outlets plan, Phase 3). */
export default async function OutletCountsPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const [catalog, counts] = available ? await Promise.all([listOutletCatalog(service, tenant.id, outlet.id), listCounts(service, tenant.id, outlet.id)]) : [null, []];

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Stock counts" description="Count what is really on the shelf. Differences are shown to the head of this point of sale, who approves the correction." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletCountsClient
            slug={slug}
            outletId={outlet.id}
            canManage={canManage}
            paused={paused}
            currency={currency}
            products={(catalog?.products ?? []).map((p) => ({ id: p.id, name: p.name, barcode: p.barcode, sku: p.sku, unit: p.unit }))}
            categories={catalog?.categories ?? []}
            initialCounts={counts}
          />
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
