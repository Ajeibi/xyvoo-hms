import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { DepartmentMergeSetup } from "@/components/hms/settings/DepartmentMergeSetup";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { departmentMergesAvailable, loadDepartmentMerges } from "@/lib/hms/department-merges-store";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { loadOutlets, outletInfos } from "@/lib/hms/outlets";

export const metadata: Metadata = { title: "Departments" };

/** Department merge: let one department also handle others. Owner and admin only. */
export default async function DepartmentsSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.isOwnerOrAdmin) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const [merges, available, logins, outlets] = tenant
    ? await Promise.all([
        loadDepartmentMerges(tenant.id, createServerSupabaseClient()),
        departmentMergesAvailable(createServerSupabaseClient()),
        getDepartmentLoginsForTenant(tenant.id, { includeSuspended: false }),
        loadOutlets(tenant.id),
      ])
    : [[], true, [], []];

  return (
    <HMSLayout slug={slug} requiredSection="settings">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Settings"
          title="Departments"
          description="A small hotel can let one department also handle the work of others, so one person on one computer does several jobs under their own login. Switching a merge off deletes nothing."
        />
        <DepartmentMergeSetup
          slug={slug}
          initialMerges={merges}
          available={available}
          outlets={outletInfos(outlets)}
          logins={logins.map((l) => ({ userId: l.userId, fullName: l.fullName, departmentRole: l.departmentRole, staffLevel: l.staffLevel }))}
        />
      </HmsPage>
    </HMSLayout>
  );
}
