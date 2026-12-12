import HMSLayout from "@/components/hms/HMSLayout";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { AccountsConfirmationsClient } from "@/components/hms/accounts/AccountsConfirmationsClient";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";

export default async function AccountsConfirmationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);

  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="accounts-confirmations">
        <HmsPage wide>
          <HmsPageHeader eyebrow="Accounts" meaning="money" title="Awaiting confirmation" description="Hotel not found." />
        </HmsPage>
      </HMSLayout>
    );
  }

  return (
    <HMSLayout slug={slug} requiredSection="accounts-confirmations">
      <AccountsConfirmationsClient slug={slug} canAccessAllDepartments={access.canAccessAllDepartments} />
    </HMSLayout>
  );
}
