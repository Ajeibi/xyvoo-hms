import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletTillClient } from "@/components/hms/outlets/OutletTillClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { loadLastCount, loadOpenShift, loadSales, loadTillProducts, tillAvailable } from "@/lib/hms/outlet-till";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Till" };

/** The till of a point of sale (outlets plan, Phase 4). */
export default async function OutletTillPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await tillAvailable(service);
  const [products, catalog, shift] = available
    ? await Promise.all([loadTillProducts(service, tenant.id, outlet.id), listOutletCatalog(service, tenant.id, outlet.id), loadOpenShift(service, tenant.id, outlet.id)])
    : [[], { categories: [] }, null];
  const sales = available && shift ? await loadSales(service, tenant.id, outlet.id, { shiftId: shift.id, limit: 100 }) : [];
  const lastCount = available && !shift ? await loadLastCount(service, tenant.id, outlet.id) : null;

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="money" title="Till" description="Scan or tap to sell. Cash, POS, transfer or charge to a guest's room." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletTillClient
            slug={slug}
            outletId={outlet.id}
            outletName={outlet.name}
            canManage={canManage}
            paused={paused}
            currency={currency}
            categories={catalog.categories.map((c) => ({ id: c.id, name: c.name }))}
            initialProducts={products}
            initialShift={shift}
            initialSales={sales}
            lastCount={lastCount}
          />
        ) : (
          <HmsAlert message="The till isn't switched on yet. The database update (20270101100000_hms_outlet_till) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
