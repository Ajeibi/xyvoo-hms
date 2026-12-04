import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { FbOrdersClient } from "@/components/hms/fb/FbOrdersClient";
import { HmsPage } from "@/components/hms/hms-ui";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { loadOrders } from "@/lib/hms/fb-orders";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { loadFnbOutletPage } from "@/lib/hms/outlet-fnb-page";

export const metadata: Metadata = { title: "Open orders" };

/** Open bills of a Bar / food point of sale: take payment, charge to a room, close (outlets plan, Phase 9). */
export default async function OutletOrdersPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, fbOutletId, service, currency } = await loadFnbOutletPage(slug, id);
  const [orders, fbSettings] = await Promise.all([
    loadOrders(service, tenant.id, { status: ["open", "sent_to_kitchen", "ready"], outletIds: [fbOutletId] }),
    getTenantFbSettings(service, tenant.id),
  ]);

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        <FbOrdersClient
          slug={slug}
          tenantId={tenant.id}
          currency={currency}
          initial={{ orders }}
          kitchenOverdueMinutes={fbSettings.kitchenOverdueMinutes}
          pointOfSale={{ fbOutletId, name: outlet.name }}
        />
      </HmsPage>
    </HMSLayout>
  );
}
