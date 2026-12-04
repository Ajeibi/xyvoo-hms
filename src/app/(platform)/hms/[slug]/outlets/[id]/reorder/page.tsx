import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletReorderClient } from "@/components/hms/outlets/OutletReorderClient";
import { loadCover } from "@/lib/hms/outlet-cover";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { listSuppliers, stockAvailable } from "@/lib/hms/outlet-stock";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Reorder" };

/** Days of cover, reorder points, suggested orders and slow movers of a point of sale (outlets plan, Phase 7). */
export default async function OutletReorderPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await stockAvailable(service);
  const [cover, suppliers] = available ? await Promise.all([loadCover(service, tenant.id, outlet), listSuppliers(service, tenant.id, outlet.id)]) : [null, []];

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title="Reorder" description="How long each product will last at the recent rate, what to order and what isn't selling." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {cover ? (
          <>
            {!cover.windowSaved && canManage ? (
              <HmsAlert message="Averages use the last 14 days. To choose 7 or 28, the database update (20270105100000_hms_outlet_cover) has to be run." />
            ) : null}
            <OutletReorderClient
              slug={slug}
              outletId={outlet.id}
              canManage={canManage}
              paused={paused}
              hotelBuys={outlet.buyingMode === "hotel"}
              currency={currency}
              supplierNames={Object.fromEntries(suppliers.map((s) => [s.id, s.name]))}
              initial={cover}
            />
          </>
        ) : (
          <HmsAlert message="Stock isn't switched on yet. The database update (20261229120000_hms_outlet_stock) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
