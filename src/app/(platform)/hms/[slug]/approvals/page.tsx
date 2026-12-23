import type { Metadata } from "next";
import Link from "next/link";
import { BellRing, ClipboardList, Send } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { LimitsForm, RequestList, WaitingList } from "@/components/hms/manager/ApprovalsClient";
import { ReportCard } from "@/components/hms/manager/ReportCard";
import { getHmsAccessContext } from "@/lib/hms/access";
import { addDaysToDate, getHotelTimeZone, hotelLocalDate } from "@/lib/hms/business-date";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { listReports, reportDepartments, sweepNowAndThen } from "@/lib/hms/manager/department-reports";
import { listSpendRequests, loadManagerSettings } from "@/lib/hms/manager/spend";
import { listNotices, listWaiting } from "@/lib/hms/manager/waiting";
import { formatLongDate, isIsoDate } from "@/lib/hms/reports/dates";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Approvals" };

const TABS = [
  { key: "waiting", label: "Waiting for you" },
  { key: "information", label: "For your information" },
  { key: "reports", label: "Department reports" },
  { key: "decided", label: "Decided" },
  { key: "limits", label: "Limits" },
] as const;

/**
 * The general manager's one place: spending to approve, what happened without needing them, and each department's
 * daily report. Anyone else sees only what they themselves sent for approval.
 */
export default async function ApprovalsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);
  // HMSLayout sends anyone who isn't signed in to this hotel away; load nothing for them.
  if (!tenant || !access.userId || access.notMember) return <HMSLayout slug={slug}>{null}</HMSLayout>;
  const service = createServerSupabaseClient();

  if (!access.canAccessAllDepartments) {
    const mine = await listSpendRequests(service, tenant.id, access.userId);
    const all = [...mine.open, ...mine.decided];
    return (
      <HMSLayout slug={slug}>
        <HmsPage>
          <HmsPageHeader eyebrow={access.roleLabel} meaning="money" title="Sent for approval" description="Spending you asked for and what the general manager decided. Nothing is recorded until they approve it." />
          {all.length ? (
            <HmsCard>
              <RequestList slug={slug} items={all} mine />
            </HmsCard>
          ) : (
            <HmsEmptyState icon={Send} title="You haven't sent anything" description="When you record spending the general manager must approve, it shows here until they decide." />
          )}
        </HmsPage>
      </HMSLayout>
    );
  }

  const tab = TABS.find((t) => t.key === sp.tab)?.key ?? "waiting";
  const [waiting, settings, timeZone] = await Promise.all([listWaiting(service, tenant.id), loadManagerSettings(service, tenant.id), getHotelTimeZone(service, tenant.id)]);
  const at = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  let body: React.ReactNode;
  if (tab === "waiting") body = <WaitingList slug={slug} items={waiting.items} />;
  else if (tab === "information") {
    const notices = await listNotices(service, tenant.id);
    body = notices.length ? (
      <HmsCard title="The last 7 days" description="Refunds, discounts, cancelled charges, leave and other things already done. Nothing here needs you to decide.">
        <ul className="divide-y divide-slate-100">
          {notices.map((n) => (
            <li key={n.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 text-sm">
              <div className="min-w-0">
                <p className="break-words font-medium text-slate-900">{n.title}</p>
                <p className="break-words text-slate-600">{n.body}</p>
              </div>
              <p className="text-slate-500">{at(n.at)}</p>
            </li>
          ))}
        </ul>
      </HmsCard>
    ) : (
      <HmsEmptyState icon={BellRing} title="Nothing to report from the last 7 days" description="Refunds, discounts, cancelled charges and leave show here as they happen." />
    );
  } else if (tab === "reports") {
    const today = hotelLocalDate(new Date(), timeZone);
    await sweepNowAndThen(service, tenant.id);
    const all = await reportDepartments(service, tenant.id);
    let date = typeof sp.date === "string" && isIsoDate(sp.date) && sp.date <= today ? sp.date : today;
    let reports = await listReports(service, tenant.id, date, all);
    // Early in the day nobody has reported yet: show yesterday's instead of an empty page.
    if (!reports.length && !sp.date) {
      date = addDaysToDate(today, -1);
      reports = await listReports(service, tenant.id, date, all);
    }
    body = (
      <div className="space-y-4">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tab" value="reports" />
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-800">Day</span>
            <input key={date} type="date" name="date" defaultValue={date} max={today} className={hmsInput} />
          </label>
          <button type="submit" className={hmsButton.secondary}>
            Show
          </button>
        </form>
        <h2 className="font-heading text-lg font-semibold text-slate-900">{formatLongDate(date)}</h2>
        {reports.length ? (
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {reports.map((r) => (
              <ReportCard key={r.department} label={r.label} figures={r.figures} note={r.note} sentByName={r.sentByName} auto={r.auto} time={at(r.sentAt)} />
            ))}
          </div>
        ) : (
          <HmsEmptyState icon={ClipboardList} title="No reports for this day" description="Heads of department send theirs from their Daily report page. The rest come on their own at the time you set under Limits." />
        )}
      </div>
    );
  } else if (tab === "decided") {
    const { decided } = await listSpendRequests(service, tenant.id);
    body = decided.length ? (
      <HmsCard title="Latest decisions" description="Purchase orders and supplier bills keep their decision on their own page.">
        <RequestList slug={slug} items={decided} />
      </HmsCard>
    ) : (
      <HmsEmptyState icon={ClipboardList} title="No decisions yet" description="Spending you approve or refuse is listed here." />
    );
  } else body = <LimitsForm slug={slug} limits={settings.limits} reportHour={settings.reportHour} />;

  return (
    <HMSLayout slug={slug}>
      <HmsPage>
        <HmsPageHeader eyebrow="General manager" meaning="money" title="Approvals" description="Spending that needs your approval, what happened without needing you, and each department's daily report." />
        {settings.ready ? null : (
          <HmsWarning title="Not fully switched on">Only purchase orders and supplier bills wait for you so far. The hotel&apos;s database needs its latest update before other spending, limits and department reports work.</HmsWarning>
        )}
        <nav aria-label="Approvals" className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={`/hms/${slug}/approvals${t.key === "waiting" ? "" : `?tab=${t.key}`}`}
              aria-current={t.key === tab ? "page" : undefined}
              className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm ${t.key === tab ? "border-blue-300 bg-blue-50 font-medium text-blue-800" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
            >
              {t.label}
              {t.key === "waiting" && waiting.items.length ? ` (${waiting.items.length})` : ""}
            </Link>
          ))}
        </nav>
        {body}
      </HmsPage>
    </HMSLayout>
  );
}
