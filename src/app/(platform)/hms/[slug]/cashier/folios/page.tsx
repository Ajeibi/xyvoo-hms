import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { FoliosClient } from "@/components/hms/cashier/FoliosClient";
import { getBusinessDate } from "@/lib/hms/business-date";
import { listSettleable } from "@/lib/hms/cashier/folios";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { getOpenShift } from "@/lib/hms/cashier/shifts";

export const metadata: Metadata = { title: "Settle folios" };

export default async function CashierFoliosPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier-folios");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't settle bills." />;
  if (page) {
    const { auth } = page;
    const info = await getBusinessDate(auth.service, auth.tenant.id);
    const [rows, shift] = await Promise.all([listSettleable(auth.service, auth.tenant.id, info.businessDate), getOpenShift(auth.service, auth.tenant.id, auth.user.id)]);
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Settle folios" description="Open a bill to see what is owed, take cash, card or bank transfer (alone or split), and print the receipt." />
        <CashierSubNav slug={slug} sections={page.sections} />
        <FoliosClient slug={slug} currency={page.currency} settings={page.settings} initialRows={rows} hasOpenShift={Boolean(shift)} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-folios">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
