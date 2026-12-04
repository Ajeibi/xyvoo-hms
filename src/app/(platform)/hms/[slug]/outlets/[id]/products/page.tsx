import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletProductsClient } from "@/components/hms/outlets/OutletProductsClient";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { listOutletCatalog } from "@/lib/hms/outlet-products";
import { loadServiceSetups } from "@/lib/hms/outlet-services";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Products" };

/** A point of sale's products: its own list with barcodes, prices and categories (outlets plan, Phase 2). */
export default async function OutletProductsPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  if (!outlet || !tenant) redirect(access.homePath);
  // A bar / food outlet keeps its menu in the restaurant and bar system.
  if (outlet.template === "fnb") redirect(outletHomePath(slug, outlet.id));
  const service = createServerSupabaseClient();
  const [{ products, categories, available }, services] = await Promise.all([
    listOutletCatalog(service, tenant.id, outlet.id),
    loadServiceSetups(service, tenant.id, outlet.id),
  ]);
  const currency = normalizePricingSetup(tenant.pricing_setup).currency;

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={outlet.name}
          meaning="stock"
          title="Products"
          description="What this point of sale sells and uses, with barcodes and prices. Separate from the hotel store."
        />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletProductsClient
            slug={slug}
            outlet={{ id: outlet.id, name: outlet.name, template: outlet.template, paused: outlet.status === "paused" }}
            canManage={canManageOutlet(access)}
            currency={currency}
            initialProducts={products}
            initialCategories={categories}
            initialSetups={services.setups}
            servicesAvailable={services.available}
          />
        ) : (
          <HmsAlert message="Products aren't switched on yet. The database update (20261229110000_hms_outlet_products) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
