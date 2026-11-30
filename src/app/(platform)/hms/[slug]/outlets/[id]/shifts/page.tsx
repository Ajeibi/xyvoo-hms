import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletShiftsClient } from "@/components/hms/outlets/OutletShiftsClient";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { loadShiftSummaries, tillAvailable } from "@/lib/hms/outlet-till";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Shifts" };

/** A point of sale's shifts: close the open one with a cash count, and see each shift's takings. */
export default async function OutletShiftsPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, paused, currency } = await loadRetailOutletPage(slug, id);
  const service = createServerSupabaseClient();
  const available = await tillAvailable(service);
  const shifts = available ? await loadShiftSummaries(service, tenant.id, outlet.id) : [];

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="money" title="Shifts" description="Close the till with a cash count. Each shift shows its sales by payment method and any cash over or short." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {available ? (
          <OutletShiftsClient slug={slug} outletId={outlet.id} paused={paused} currency={currency} initialShifts={shifts} />
        ) : (
          <HmsAlert message="Shifts aren't switched on yet. The database update (20270101100000_hms_outlet_till) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
