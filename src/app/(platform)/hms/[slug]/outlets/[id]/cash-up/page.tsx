import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { FbCashUpClient } from "@/components/hms/fb/FbCashUpClient";
import { HmsPage } from "@/components/hms/hms-ui";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { loadFnbOutletPage } from "@/lib/hms/outlet-fnb-page";

export const metadata: Metadata = { title: "Cash-up" };

/** The till cash-up of a Bar / food point of sale (outlets plan, Phase 9). */
export default async function OutletCashUpPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, outlet, fbOutletId, currency } = await loadFnbOutletPage(slug, id);

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        <FbCashUpClient slug={slug} currency={currency} outlets={[{ id: fbOutletId, name: outlet.name }]} eyebrow={outlet.name} />
      </HmsPage>
    </HMSLayout>
  );
}
