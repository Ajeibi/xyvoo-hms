import { Suspense } from "react";
import HMSLayout from "@/components/hms/HMSLayout";
import { InventoryOfflineData } from "@/components/hms/inventory/InventoryOfflineData";
import { listOpenDrafts } from "@/lib/hms/inventory-offline";
import { InventorySubNav } from "@/components/hms/inventory/InventorySubNav";
import { InventoryLiveRefresh } from "@/components/hms/inventory/InventoryLiveRefresh";
import { InventoryWasteClient } from "@/components/hms/inventory/InventoryWasteClient";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getRecentMovements } from "@/lib/hms/inventory-stock";
import { listItems, listLocations } from "@/lib/hms/inventory-items";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";

export default async function InventoryWastePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const currency = normalizePricingSetup(tenant?.pricing_setup).currency;

  let movements: Awaited<ReturnType<typeof getRecentMovements>> = [];
  let locations: Awaited<ReturnType<typeof listLocations>> = [];
  let items: Awaited<ReturnType<typeof listItems>> = [];
  let drafts: Awaited<ReturnType<typeof listOpenDrafts>> = [];

  if (tenant) {
    const supabase = createServerSupabaseClient();
    [movements, locations, items, drafts] = await Promise.all([
      getRecentMovements(supabase, tenant.id, { movementType: "waste", limit: 100 }),
      listLocations(supabase, tenant.id),
      listItems(supabase, tenant.id, { activeOnly: true, excludeFixedAssets: true }),
      // Before the migration is run the table is missing: the page still works without drafts.
      listOpenDrafts(supabase, tenant.id, "waste").catch(() => []),
    ]);
  }

  return (
    <HMSLayout slug={slug} requiredSection="inventory-waste">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Inventory"
          meaning="stock"
          title="Waste & spoilage"
          description="Log stock lost to breakage, spoilage or expiry. It comes off stock straight away, with the reason kept on record."
        />
        <InventorySubNav slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
        {tenant ? (
          <Suspense fallback={null}>
            <InventoryOfflineData slug={slug} tenantId={tenant.id} />
          </Suspense>
        ) : null}
        {tenant ? <InventoryLiveRefresh tenantId={tenant.id} /> : null}
        <InventoryWasteClient
          slug={slug}
          drafts={drafts}
          initialMovements={movements}
          locations={locations}
          items={items}
          currency={currency}
          canCreateItem={access.canAccessAllDepartments}
        />
      </HmsPage>
    </HMSLayout>
  );
}
