import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { CashierSettingsClient } from "@/components/hms/cashier/CashierSettingsClient";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";

export const metadata: Metadata = { title: "Cashier settings" };

export default async function CashierSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier-settings");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't open the Cashier settings." />;
  if (page) {
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Cashier settings" description="How shifts, counts, receipts and approvals work for this hotel." />
        <CashierSubNav slug={slug} sections={page.sections} />
        <CashierSettingsClient slug={slug} currency={page.currency} initial={page.settings} canEdit={page.auth.canManage} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-settings">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
