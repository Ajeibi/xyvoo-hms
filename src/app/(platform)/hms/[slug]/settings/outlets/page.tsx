import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletsSettings } from "@/components/hms/settings/OutletsSettings";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { countOutletLogins, loadOutlets, outletsAvailable } from "@/lib/hms/outlets";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Points of sale" };

/** Settings > Points of sale: the hotel's own shops, cyber cafe, pool bar. Owner and admin only. */
export default async function OutletsSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.isOwnerOrAdmin) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const service = createServerSupabaseClient();
  const [outlets, available] = tenant ? await Promise.all([loadOutlets(tenant.id, service), outletsAvailable(service)]) : [[], false];
  const logins = tenant ? await Promise.all(outlets.map((o) => countOutletLogins(service, tenant.id, o.id))) : [];

  return (
    <HMSLayout slug={slug} requiredSection="settings">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Settings"
          meaning="stock"
          title="Points of sale"
          description="Shops and services the hotel runs besides its main departments: a book shop, kiosk, cyber cafe or pool bar. Each one gets its own head, staff, stock, sales and reports. Pausing one keeps all its records."
        />
        <OutletsSettings slug={slug} available={available} initialOutlets={outlets.map((o, i) => ({ ...o, logins: logins[i] ?? 0 }))} />
      </HmsPage>
    </HMSLayout>
  );
}
