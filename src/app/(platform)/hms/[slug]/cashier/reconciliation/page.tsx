import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { ReconciliationClient } from "@/components/hms/cashier/ReconciliationClient";
import { getBusinessDate } from "@/lib/hms/business-date";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";

export const metadata: Metadata = { title: "Cash-up" };

export default async function CashierReconciliationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier-reconciliation");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't see cash-ups." />;
  if (page) {
    const info = await getBusinessDate(page.auth.service, page.auth.tenant.id);
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Daily cash-up" description="Hand in your day when your shifts are closed. A manager or Accounts accepts it; after that it is locked." />
        <CashierSubNav slug={slug} sections={page.sections} />
        <ReconciliationClient slug={slug} currency={page.currency} userId={page.auth.user.id} initialDate={info.businessDate} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-reconciliation">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
