import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { FbPosClient } from "@/components/hms/fb/FbPosClient";
import { HmsPage, HmsWarning } from "@/components/hms/hms-ui";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { loadFnbOutletPage } from "@/lib/hms/outlet-fnb-page";

export const metadata: Metadata = { title: "POS" };

/** The POS of a Bar / food point of sale: its own menu only (outlets plan, Phase 9). */
export default async function OutletPosPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, config, paused, currency } = await loadFnbOutletPage(slug, id);

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {paused ? (
          <HmsWarning title="Paused">Nothing can be sold here until an owner or admin switches it back on.</HmsWarning>
        ) : (
          <FbPosClient
            slug={slug}
            tenantId={tenant.id}
            currency={currency}
            initial={{ config }}
            pointOfSale={{ name: outlet.name, menuUrl: `/hms/${slug}/outlets/${outlet.id}/menu` }}
          />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
