import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletStockClient } from "@/components/hms/outlets/OutletStockClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { loadStock, stockAvailable } from "@/lib/hms/outlet-stock";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Stock" };

/** What is on a point of sale's shelf (outlets plan, Phase 3). */
export default async function OutletStockPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const stock = available ? await loadStock(service, tenant.id, outlet.id) : [];

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Stock" description="What is on the shelf, what it cost and what is running low. Separate from the hotel store." />
        {available ? (
          <OutletStockClient slug={slug} outletId={outlet.id} canManage={canManage} paused={paused} currency={currency} initialStock={stock} />
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
