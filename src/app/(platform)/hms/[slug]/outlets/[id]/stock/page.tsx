import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletStockClient } from "@/components/hms/outlets/OutletStockClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { loadStock, stockAvailable } from "@/lib/hms/outlet-stock";
import { effectiveReorderPoints } from "@/lib/hms/outlet-cover";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Stock" };

/** What is on a point of sale's shelf (outlets plan, Phase 3). */
export default async function OutletStockPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const [rawStock, reorderPoints] = available
    ? await Promise.all([loadStock(service, tenant.id, outlet.id), effectiveReorderPoints(service, tenant.id, outlet.id)])
    : [[], new Map<string, number | null>()];
  // "Running low" uses the worked-out reorder point (Phase 7) when the product has no fixed one.
  const stock = rawStock.map((s) => ({ ...s, reorderPoint: s.reorderPoint ?? reorderPoints.get(s.productId) ?? null }));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Stock" description="What is on the shelf, what it cost and what is running low. Separate from the hotel store." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletStockClient slug={slug} outletId={outlet.id} canManage={canManage} paused={paused} currency={currency} initialStock={stock} />
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
