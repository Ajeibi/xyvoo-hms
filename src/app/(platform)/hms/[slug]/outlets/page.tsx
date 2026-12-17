import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Store } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsPill, hmsButton } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { loadOutlets } from "@/lib/hms/outlets";
import { outletHomePath, templateLabel } from "@/lib/hms/outlet-keys";
import { OutletsTodayCard } from "@/components/hms/outlets/OutletsTodayCard";
import { postingDate } from "@/lib/hms/business-date";
import { loadOutletsDay } from "@/lib/hms/outlet-reports";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Points of sale" };

/** Every point of sale, for owners and admins. Anyone else goes to their own. */
export default async function OutletsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.canAccessAllDepartments) {
    const own = access.outlets?.[0];
    redirect(own ? outletHomePath(slug, own.id) : access.homePath);
  }
  const tenant = await getHotelTenantBySlug(slug);
  const outlets = tenant ? await loadOutlets(tenant.id) : [];
  const service = createServerSupabaseClient();
  const date = tenant && outlets.length ? await postingDate(service, tenant.id) : "";
  const today = tenant && outlets.length ? await loadOutletsDay(service, tenant.id, date, outlets).catch(() => []) : [];

  return (
    <HMSLayout slug={slug} requiredSection="outlets">
      <HmsPage wide>
        <HmsPageHeader
          meaning="stock"
          title="Points of sale"
          description="The shops and services the hotel runs besides its main departments."
          actions={
            <Link href={`/hms/${slug}/settings/outlets`} className={hmsButton.secondary}>
              Manage in Settings
            </Link>
          }
        />
        {outlets.length === 0 ? (
          <HmsEmptyState
            icon={Store}
            meaning="stock"
            title="No points of sale yet"
            description="Add a book shop, kiosk, cyber cafe or pool bar in Settings."
            action={
              <Link href={`/hms/${slug}/settings/outlets`} className={hmsButton.primary}>
                Add a point of sale
              </Link>
            }
          />
        ) : (
          <div className="space-y-6">
          {tenant ? <OutletsTodayCard slug={slug} date={date} rows={today} currency={normalizePricingSetup(tenant.pricing_setup).currency} linkAll={false} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {outlets.map((o) => (
              <HmsCard key={o.id} title={o.name} icon={Store} meaning="stock">
                <div className="flex flex-wrap items-center gap-2">
                  <HmsPill tone="blue">{templateLabel(o.template)}</HmsPill>
                  {o.status === "paused" ? <HmsPill tone="amber">Paused</HmsPill> : <HmsPill tone="green">Open</HmsPill>}
                </div>
                <Link href={outletHomePath(slug, o.id)} className={`${hmsButton.small} mt-3`}>
                  Open
                </Link>
              </HmsCard>
            ))}
          </div>
          </div>
        )}
      </HmsPage>
    </HMSLayout>
  );
}
