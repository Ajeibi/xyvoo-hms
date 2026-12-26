import HMSLayout from "@/components/hms/HMSLayout";
import { InventorySubNav } from "@/components/hms/inventory/InventorySubNav";
import { InventoryRequisitionsClient } from "@/components/hms/inventory/InventoryRequisitionsClient";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listRequisitionPage, type RequisitionPage } from "@/lib/hms/inventory-requisitions";
import { listLocations, listItems } from "@/lib/hms/inventory-items";

export default async function InventoryRequisitionsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);

  let first: RequisitionPage = {
    requisitions: [],
    total: 0,
    counts: { all: 0, pending: 0, approved: 0, partially_issued: 0, issued: 0, rejected: 0, cancelled: 0 },
  };
  let locations: Awaited<ReturnType<typeof listLocations>> = [];
  let items: Awaited<ReturnType<typeof listItems>> = [];

  if (tenant) {
    const supabase = createServerSupabaseClient();
    [first, locations, items] = await Promise.all([
      listRequisitionPage(supabase, tenant.id),
      listLocations(supabase, tenant.id),
      listItems(supabase, tenant.id, { activeOnly: true, excludeFixedAssets: true }),
    ]);
  }

  return (
    <HMSLayout slug={slug} requiredSection="inventory-requisitions">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Inventory"
          meaning="stock"
          title="Requisitions"
          description="Department requests for stock: approve them, then issue the stock from the store."
        />
        <InventorySubNav slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
        <InventoryRequisitionsClient
          slug={slug}
          tenantId={tenant?.id ?? null}
          first={first}
          locations={locations}
          items={items}
          canCreateItem={access.canAccessAllDepartments}
        />
      </HmsPage>
    </HMSLayout>
  );
}
