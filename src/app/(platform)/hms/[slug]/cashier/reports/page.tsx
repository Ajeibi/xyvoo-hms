import type { Metadata } from "next";
import Link from "next/link";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { ReportView } from "@/components/hms/reports/ReportView";
import { getBusinessDate } from "@/lib/hms/business-date";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { buildCashierReport, CASHIER_REPORTS, isCashierReportKey } from "@/lib/hms/cashier/reports";
import { isIsoDate, monthStart } from "@/lib/hms/reports/dates";

export const metadata: Metadata = { title: "Cashier reports" };

export default async function CashierReportsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ report?: string; from?: string; to?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const page = await loadCashierPage(slug, "cashier-reports");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't open the Cashier reports." />;
  if (page) {
    const { auth } = page;
    const info = await getBusinessDate(auth.service, auth.tenant.id);
    const key = sp.report && isCashierReportKey(sp.report) ? sp.report : "shift-summary";
    const from = isIsoDate(sp.from ?? null) ? sp.from! : monthStart(info.businessDate);
    const to = isIsoDate(sp.to ?? null) ? sp.to! : info.businessDate;
    const [a, b] = from <= to ? [from, to] : [to, from];
    const doc = await buildCashierReport(key, { service: auth.service, tenantId: auth.tenant.id, currency: page.currency, timeZone: info.timeZone, cashierId: auth.seesAll ? null : auth.user.id }, a, b);
    const exportHref = (format: string) => `/api/hotel/cashier/reports/export?${new URLSearchParams({ slug, report: key, format, from: a, to: b })}`;
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Cashier reports" description={auth.seesAll ? "Figures for the whole team." : "Your own figures."} />
        <CashierSubNav slug={slug} sections={page.sections} />
        <HmsCard title="Choose a report" icon={Wallet} meaning="money">
          <form method="get" className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
            <select name="report" defaultValue={key} aria-label="Report" className={hmsInput}>
              {CASHIER_REPORTS.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
            </select>
            <input name="from" type="date" defaultValue={a} aria-label="From" className={hmsInput} />
            <input name="to" type="date" defaultValue={b} aria-label="To" className={hmsInput} />
            <button type="submit" className={hmsButton.primary}>Show</button>
          </form>
          <p className="mt-2 text-sm text-slate-600">{CASHIER_REPORTS.find((r) => r.key === key)?.description}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(["csv", "pdf", "xlsx"] as const).map((f) => (
              <Link key={f} href={exportHref(f)} prefetch={false} className={hmsButton.small}>Download {f === "xlsx" ? "Excel" : f.toUpperCase()}</Link>
            ))}
          </div>
        </HmsCard>
        <ReportView document={doc} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-reports">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
