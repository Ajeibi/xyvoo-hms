import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsAlert, HmsPage, HmsPageHeader, HmsWarning } from "@/components/hms/hms-ui";
import { OutletLogClient } from "@/components/hms/outlets/OutletLogClient";
import { ReportPeriodForm } from "@/components/hms/outlets/OutletReportView";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { getHmsAccessContext } from "@/lib/hms/access";
import { addDaysToDate, postingDate } from "@/lib/hms/business-date";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { loadDailyLog } from "@/lib/hms/outlet-daily-log";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { reportPeriod } from "@/lib/hms/outlet-report-rules";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Daily log" };

type Props = { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ from?: string | string[]; to?: string | string[] }> };

/** The daily log of a point of sale (outlets plan, Phase 10): anyone holding it writes and reads; every template. */
export default async function OutletLogPage({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  if (!outlet || !tenant) redirect(access.homePath);
  const service = createServerSupabaseClient();
  const today = await postingDate(service, tenant.id);
  const asked = await searchParams;
  // Two weeks unless a period is asked for.
  const period = reportPeriod(asked.from || asked.to ? asked : { from: addDaysToDate(today, -13), to: today }, today);
  const entries = await loadDailyLog(service, tenant.id, outlet.id, period.from, period.to);
  const base = outletHomePath(slug, outlet.id);

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage>
        <HmsPageHeader eyebrow={outlet.name} meaning="neutral" title="Daily log" description="What happened each day: notes, incidents and the handover to the next shift." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {outlet.status === "paused" ? <HmsWarning title="Paused">This point of sale is paused. Its log can still be read and written.</HmsWarning> : null}
        <ReportPeriodForm
          action={`${base}/log`}
          from={period.from}
          to={period.to}
          today={today}
          yesterday={addDaysToDate(today, -1)}
          weekAgo={addDaysToDate(today, -6)}
          monthStart={`${today.slice(0, 8)}01`}
        />
        {entries ? (
          <OutletLogClient key={`${period.from}-${period.to}`} slug={slug} outletId={outlet.id} userId={access.userId ?? null} canManage={canManageOutlet(access)} today={today} initial={entries} />
        ) : (
          <HmsAlert message="The daily log isn't switched on yet. The database update (20270108100000_hms_outlet_daily_log) hasn't been run." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
