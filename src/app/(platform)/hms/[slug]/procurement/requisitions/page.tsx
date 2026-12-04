import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { ProcurementSubNav } from "@/components/hms/procurement/ProcurementSubNav";
import { ProcurementRequisitionsInboxClient } from "@/components/hms/procurement/ProcurementRequisitionsInboxClient";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listSourceableRequisitionLines } from "@/lib/hms/procurement-orders";
import { listVendors } from "@/lib/hms/procurement-vendors";
import { listOutletRequestsForProcurement } from "@/lib/hms/outlet-hotel-purchasing";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { ProcurementOutletRequestsPanel } from "@/components/hms/procurement/ProcurementOutletRequestsPanel";

export default async function ProcurementRequisitionsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);

  let lines: Awaited<ReturnType<typeof listSourceableRequisitionLines>> = [];
  let outletRequests: Awaited<ReturnType<typeof listOutletRequestsForProcurement>> = [];
  let vendors: { id: string; name: string }[] = [];
  if (tenant) {
    const supabase = createServerSupabaseClient();
    // Requests from points of sale the hotel buys for (outlets plan, Phase 6); empty until that update has run.
    const [reqLines, outletReqs, vendorRows] = await Promise.all([
      listSourceableRequisitionLines(supabase, tenant.id),
      listOutletRequestsForProcurement(supabase, tenant.id),
      listVendors(supabase, tenant.id, { status: ["active", "preferred"] }),
    ]);
    lines = reqLines;
    outletRequests = outletReqs;
    vendors = vendorRows.map((v) => ({ id: v.id, name: v.name }));
  }
  const currency = tenant ? normalizePricingSetup(tenant.pricing_setup).currency : "NGN";

  return (
    <HMSLayout slug={slug} requiredSection="procurement-requisitions">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Procurement"
          meaning="stock"
          title="Requisitions"
          description="Approved requests from Inventory and Admin/GM waiting to be sourced. Only Inventory or an Admin/GM can raise a requisition."
        />
        <ProcurementSubNav slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
        <div className="space-y-6">
          <ProcurementOutletRequestsPanel slug={slug} requests={outletRequests} vendors={vendors} currency={currency} />
          <ProcurementRequisitionsInboxClient slug={slug} lines={lines} />
        </div>
      </HmsPage>
    </HMSLayout>
  );
}
