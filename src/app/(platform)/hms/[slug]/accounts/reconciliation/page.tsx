import HMSLayout from "@/components/hms/HMSLayout";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { AccountsReconciliationClient } from "@/components/hms/accounts/AccountsReconciliationClient";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";

export default async function AccountsReconciliationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);

  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="accounts-reconciliation">
        <HmsPage wide>
          <HmsPageHeader eyebrow="Accounts" meaning="money" title="Payment reconciliation" description="Hotel not found." />
        </HmsPage>
      </HMSLayout>
    );
  }

  return (
    <HMSLayout slug={slug} requiredSection="accounts-reconciliation">
      <AccountsReconciliationClient slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
    </HMSLayout>
  );
}
