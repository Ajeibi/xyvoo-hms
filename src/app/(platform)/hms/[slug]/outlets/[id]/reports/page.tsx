import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader, HmsWarning } from "@/components/hms/hms-ui";
import { OutletReportView, ReportPeriodForm } from "@/components/hms/outlets/OutletReportView";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { PrintLabelsButton } from "@/components/hms/outlets/PrintLabelsButton";
import { getHmsAccessContext } from "@/lib/hms/access";
import { addDaysToDate, postingDate } from "@/lib/hms/business-date";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { linkFbOutlet } from "@/lib/hms/outlet-fb-link";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { reportPeriod } from "@/lib/hms/outlet-report-rules";
import { loadFnbReport, loadRetailReport } from "@/lib/hms/outlet-reports";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Reports" };

type Props = { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ from?: string | string[]; to?: string | string[] }> };

/**
 * Reports of a point of sale (outlets plan, Phase 10): sales by item, staff, shift and payment method; for shops and
 * services also stock value and movement, count variance and days of cover. Bar / food outlets report from their
 * F&B orders. Its HOD and owners/admins only (costs and staff takings); staff go back to the overview.
 */
export default async function OutletReportsPage({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const found = tenant ? await outletForPage(access, tenant.id, id) : null;
  if (!found || !tenant) redirect(access.homePath);
  if (!canManageOutlet(access)) redirect(outletHomePath(slug, found.id));
  const service = createServerSupabaseClient();
  const outlet = found.template === "fnb" ? await linkFbOutlet(service, tenant.id, found) : found;
  const currency = normalizePricingSetup(tenant.pricing_setup).currency;

  const today = await postingDate(service, tenant.id);
  const period = reportPeriod(await searchParams, today);
  const report =
    outlet.template === "fnb"
      ? await loadFnbReport(service, tenant.id, outlet, period.from, period.to)
      : await loadRetailReport(service, tenant.id, outlet, period.from, period.to);
  const base = outletHomePath(slug, outlet.id);
  const title = period.from === period.to ? `Reports for ${period.from}` : `Reports for ${period.from} to ${period.to}`;

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={outlet.name}
          meaning="money"
          title={title}
          description={
            outlet.template === "fnb"
              ? "Sales from this point of sale's bar orders: by item, staff, till and payment method. A bill counts on the day it was closed."
              : "Sales by item, staff, shift and payment method, stock value and movement, count differences and days of cover. A sale counts on its business day."
          }
          actions={<PrintLabelsButton />}
        />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        <ReportPeriodForm
          action={`${base}/reports`}
          from={period.from}
          to={period.to}
          today={today}
          yesterday={addDaysToDate(today, -1)}
          weekAgo={addDaysToDate(today, -6)}
          monthStart={`${today.slice(0, 8)}01`}
        />
        {period.clipped ? <HmsWarning title="Shortened">A report covers at most 92 days, so it starts on {period.from}.</HmsWarning> : null}
        <OutletReportView report={report} currency={currency} base={base} />
      </HmsPage>
    </HMSLayout>
  );
}
