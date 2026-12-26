import HMSLayout from "@/components/hms/HMSLayout";
import { InventorySubNav } from "@/components/hms/inventory/InventorySubNav";
import { InventoryLiveRefresh } from "@/components/hms/inventory/InventoryLiveRefresh";
import { InventoryTransfersClient } from "@/components/hms/inventory/InventoryTransfersClient";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listTransfers } from "@/lib/hms/inventory-transfers";
import { listItems, listLocations } from "@/lib/hms/inventory-items";

export default async function InventoryTransfersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);

  let transfers: Awaited<ReturnType<typeof listTransfers>> = [];
  let locations: Awaited<ReturnType<typeof listLocations>> = [];
  let items: Awaited<ReturnType<typeof listItems>> = [];

  if (tenant) {
    const supabase = createServerSupabaseClient();
    [transfers, locations, items] = await Promise.all([
      listTransfers(supabase, tenant.id, { limit: 100 }),
      listLocations(supabase, tenant.id),
      listItems(supabase, tenant.id, { activeOnly: true, excludeFixedAssets: true }),
    ]);
  }

  return (
    <HMSLayout slug={slug} requiredSection="inventory-transfers">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Inventory"
          meaning="stock"
          title="Transfers"
          description="Move stock between stores. It leaves the source store straight away and arrives once receipt is confirmed."
        />
        <InventorySubNav slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
        {tenant ? <InventoryLiveRefresh tenantId={tenant.id} /> : null}
        <InventoryTransfersClient
          slug={slug}
          initialTransfers={transfers}
          locations={locations}
          items={items}
          canCreateItem={access.canAccessAllDepartments}
        />
      </HmsPage>
    </HMSLayout>
  );
}
