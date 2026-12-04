import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { ProcurementSubNav } from "@/components/hms/procurement/ProcurementSubNav";
import { ProcurementReceivingClient } from "@/components/hms/procurement/ProcurementReceivingClient";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listPurchaseOrdersAwaitingReceipt, listProcurementReceipts, outletReceiptAsProcurement } from "@/lib/hms/procurement-receiving";
import { listOutletPoReceipts } from "@/lib/hms/outlet-hotel-purchasing";
import { getPurchaseOrderById } from "@/lib/hms/procurement-orders";
import { getChecklistItemsByItemId } from "@/lib/hms/procurement-quality";
import { listLocations } from "@/lib/hms/inventory-items";

export default async function ProcurementReceivingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ poId?: string }>;
}) {
  const { slug } = await params;
  const { poId } = await searchParams;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);

  let awaitingOrders: Awaited<ReturnType<typeof listPurchaseOrdersAwaitingReceipt>> = [];
  let receipts: Awaited<ReturnType<typeof listProcurementReceipts>> = [];
  let locations: Awaited<ReturnType<typeof listLocations>> = [];
  let checklistByItemId: Record<string, string[]> = {};
  let preselectedOrder = null;

  if (tenant) {
    const supabase = createServerSupabaseClient();
    let outletReceipts: Awaited<ReturnType<typeof listOutletPoReceipts>> = [];
    [awaitingOrders, receipts, locations, outletReceipts] = await Promise.all([
      listPurchaseOrdersAwaitingReceipt(supabase, tenant.id),
      listProcurementReceipts(supabase, tenant.id, { limit: 50 }),
      listLocations(supabase, tenant.id),
      listOutletPoReceipts(supabase, tenant.id, { limit: 50 }),
    ]);
    // Goods received for a point of sale (outlets plan, Phase 6) sit in the same list, the outlet named as the store.
    receipts = [...receipts, ...outletReceipts.map(outletReceiptAsProcurement)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
    if (poId) preselectedOrder = await getPurchaseOrderById(supabase, tenant.id, poId);

    const itemIds = awaitingOrders.flatMap((o) => o.lines.map((l) => l.item_id).filter((id): id is string => Boolean(id)));
    checklistByItemId = await getChecklistItemsByItemId(supabase, tenant.id, itemIds);
  }

  return (
    <HMSLayout slug={slug} requiredSection="procurement-receiving">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Procurement"
          meaning="stock"
          title="Receiving"
          description="Record goods received against a purchase order, run the quality checklist, and flag discrepancies before stock is accepted."
        />
        <ProcurementSubNav slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
        <ProcurementReceivingClient
          slug={slug}
          awaitingOrders={awaitingOrders}
          receipts={receipts}
          locations={locations}
          checklistByItemId={checklistByItemId}
          preselectedOrder={preselectedOrder}
        />
      </HmsPage>
    </HMSLayout>
  );
}
