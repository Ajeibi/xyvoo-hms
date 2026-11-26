import HMSLayout from "@/components/hms/HMSLayout";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug, listRoomUnitsForTenant } from "@/lib/hms/data";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { listOpenHousekeepingTasks } from "@/lib/hms/housekeeping-tasks";
import { getTenantHousekeepingSettings } from "@/lib/hms/housekeeping-settings";
import { HousekeepingBoardClient } from "@/components/hms/housekeeping/HousekeepingBoardClient";

export default async function HousekeepingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [access, tenant] = await Promise.all([getHmsAccessContext(slug), getHotelTenantBySlug(slug)]);

  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="housekeeping">
        <div className="px-8 py-8">
          <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900">Housekeeping</h1>
          <p className="mt-1 text-base text-slate-600">Hotel not found.</p>
        </div>
      </HMSLayout>
    );
  }

  const caps = getHousekeepingCapabilities({
    membershipRole: access.role ?? "staff",
    departmentRoles: access.departmentRoles,
  });

  const service = createServerSupabaseClient();
  const [tasks, settings, rooms] = await Promise.all([
    listOpenHousekeepingTasks(service, tenant.id),
    getTenantHousekeepingSettings(service, tenant.id),
    listRoomUnitsForTenant(tenant.id),
  ]);

  return (
    <HMSLayout slug={slug} requiredSection="housekeeping">
      <HousekeepingBoardClient
        slug={slug}
        tenantId={tenant.id}
        tasks={tasks}
        settings={settings}
        canManage={caps.canManageAssignments}
        canCreateManualTask={caps.canCreateManualTask}
        canAccessAllDepartments={access.canAccessAllDepartments}
        rooms={rooms.map((r) => ({ id: r.id, roomCode: r.room_code, floor: r.floor }))}
      />
    </HMSLayout>
  );
}
