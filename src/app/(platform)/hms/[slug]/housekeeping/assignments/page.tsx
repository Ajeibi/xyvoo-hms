import HMSLayout from "@/components/hms/HMSLayout";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listOpenHousekeepingTasks } from "@/lib/hms/housekeeping-tasks";
import { getDepartmentLoginsBySlug } from "@/lib/hms/department-logins";
import { loadDepartmentMerges } from "@/lib/hms/department-merges-store";
import { effectiveDepartments } from "@/lib/hms/department-merges";
import { HousekeepingAssignmentsClient } from "@/components/hms/housekeeping/HousekeepingAssignmentsClient";

export default async function HousekeepingAssignmentsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);

  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="housekeeping-assignments">
        <div className="px-8 py-8">
          <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900">Assignments</h1>
          <p className="mt-1 text-base text-slate-600">Hotel not found.</p>
        </div>
      </HMSLayout>
    );
  }

  const service = createServerSupabaseClient();
  const [tasks, logins, merges] = await Promise.all([
    listOpenHousekeepingTasks(service, tenant.id),
    getDepartmentLoginsBySlug(slug),
    loadDepartmentMerges(tenant.id),
  ]);

  const attendants = logins
    // Everyone who holds Housekeeping: its own staff and any department that also handles it.
    .filter((l) => effectiveDepartments(l.departmentRole, merges).includes("Housekeeping"))
    .map((l) => ({ userId: l.userId, name: l.fullName || l.email }));

  return (
    <HMSLayout slug={slug} requiredSection="housekeeping-assignments">
      <HousekeepingAssignmentsClient
        slug={slug}
        tenantId={tenant.id}
        tasks={tasks}
        attendants={attendants}
        canAccessAllDepartments={access.canAccessAllDepartments}
      />
    </HMSLayout>
  );
}
