import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { ReceiptsClient } from "@/components/hms/cashier/ReceiptsClient";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { listReceipts } from "@/lib/hms/cashier/receipts";

export const metadata: Metadata = { title: "Receipts" };

export default async function CashierReceiptsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier-receipts");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't see receipts." />;
  if (page) {
    const { auth } = page;
    const receipts = await listReceipts(auth.service, auth.tenant.id, { cashierId: auth.seesAll ? null : auth.user.id });
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Receipts" description="Numbered in order with no gaps. A reprint is marked COPY and logged. A cancelled receipt stays on the register." />
        <CashierSubNav slug={slug} sections={page.sections} />
        <ReceiptsClient slug={slug} currency={page.currency} initial={receipts} seesAll={auth.seesAll} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-receipts">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
