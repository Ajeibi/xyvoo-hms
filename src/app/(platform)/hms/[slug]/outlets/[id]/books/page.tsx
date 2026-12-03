import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { OutletBooksClient } from "@/components/hms/outlets/OutletBooksClient";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { postingDate } from "@/lib/hms/business-date";
import { bookOutletEvents, loadBooksOverview } from "@/lib/hms/outlet-accounting";
import { loadRetailOutletPage } from "@/lib/hms/outlet-page-data";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Books" };

/** Whose books a point of sale's money goes to, its hotel balance and settlements, and (separate books) its own ledger. */
export default async function OutletBooksPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, tenant, outlet, canManage, paused, currency } = await loadRetailOutletPage(slug, id);
  if (!canManage) redirect(outletHomePath(slug, outlet.id));
  const service = createServerSupabaseClient();
  // Catch up on anything not booked yet (a till action books just after it answers), so the figures are current.
  if (access.userId) await bookOutletEvents(service, tenant.id, outlet.id, { userId: access.userId, name: "Books page" });
  const overview = await loadBooksOverview(service, tenant.id, outlet, await postingDate(service, tenant.id));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={outlet.name}
          meaning="money"
          title="Books"
          description="Where this point of sale's money is booked: the hotel's accounts, or its own separate books with a balance between it and the hotel."
        />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {overview ? (
          <OutletBooksClient slug={slug} outletId={outlet.id} outletName={outlet.name} paused={paused} currency={currency} initial={overview} />
        ) : (
          <HmsAlert message="Books aren't switched on yet. The database update (20270102100000_hms_outlet_accounting) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
