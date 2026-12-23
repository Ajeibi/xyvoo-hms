import HMSLayout from "@/components/hms/HMSLayout";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { loadManagerSettings } from "@/lib/hms/manager/spend";
import { listApprovalThresholds } from "@/lib/hms/procurement-orders";
import { AccountsSettingsClient } from "@/components/hms/accounts/AccountsSettingsClient";

export default async function AccountsSettingsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);

  const service = createServerSupabaseClient();
  const [thresholds, manager] = tenant ? await Promise.all([listApprovalThresholds(service, tenant.id), loadManagerSettings(service, tenant.id)]) : [[], null];

  return (
    <HMSLayout slug={slug} requiredSection="accounts-settings">
      <AccountsSettingsClient slug={slug} thresholds={thresholds} managerLimits={Boolean(manager?.ready)} canAccessAllDepartments={access.canAccessAllDepartments} />
    </HMSLayout>
  );
}
