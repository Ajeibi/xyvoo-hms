import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ClipboardList } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsPill } from "@/components/hms/hms-ui";
import { Figures } from "@/components/hms/manager/ReportCard";
import { SendReportForm } from "@/components/hms/manager/SendReportForm";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTimeZone, hotelLocalDate } from "@/lib/hms/business-date";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { departmentFigures, departmentsOf, listReports, reportDepartments } from "@/lib/hms/manager/department-reports";
import { formatLongDate } from "@/lib/hms/reports/dates";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Daily report" };

/** A head of department checks today's figures, adds a note and sends them to the general manager. */
export default async function DepartmentReportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);
  if (!tenant || !access.userId || access.notMember) return <HMSLayout slug={slug}>{null}</HMSLayout>;
  if (access.canAccessAllDepartments) redirect(`/hms/${slug}/approvals?tab=reports`);
  if (access.staffLevel === "staff") redirect(access.homePath);

  const service = createServerSupabaseClient();
  const timeZone = await getHotelTimeZone(service, tenant.id);
  const today = hotelLocalDate(new Date(), timeZone);
  const mine = departmentsOf(await reportDepartments(service, tenant.id), access.departmentRoles);
  const [sent, figures] = await Promise.all([
    listReports(service, tenant.id, today, mine),
    Promise.all(mine.map((d) => departmentFigures(service, tenant.id, d.key, today, timeZone).catch(() => null))),
  ]);
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });

  return (
    <HMSLayout slug={slug}>
      <HmsPage>
        <HmsPageHeader
          eyebrow={access.roleLabel}
          title="Daily report"
          description={`${formatLongDate(today)}. The figures are filled in for you. Add a note and send them to the general manager. If you don't, they go at the end of the day without one.`}
        />
        {mine.length ? (
          <div className="grid items-start gap-6 lg:grid-cols-2">
            {mine.map((d, i) => {
              const last = sent.find((r) => r.department === d.key);
              const mineToday = figures[i];
              return (
                <HmsCard key={d.key} title={d.label} actions={<HmsPill tone={last ? "green" : "amber"}>{last ? `${last.auto ? "Sent automatically" : "Sent"} at ${time(last.sentAt)}` : "Not sent yet"}</HmsPill>}>
                  {mineToday ? <Figures figures={mineToday} /> : <p className="text-sm text-slate-600">The figures couldn&apos;t be loaded. Refresh the page.</p>}
                  <SendReportForm slug={slug} department={d.key} initialNote={last?.note ?? ""} sent={Boolean(last)} />
                </HmsCard>
              );
            })}
          </div>
        ) : (
          <HmsEmptyState icon={ClipboardList} title="Your department has no daily report" description="Ask the general manager if you think it should." />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
