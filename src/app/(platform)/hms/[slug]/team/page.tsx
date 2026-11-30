import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Activity, ClipboardList, UserPlus, UserX, Users } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import DepartmentAccessSetup from "@/components/hms/DepartmentAccessSetup";
import ApprovalPinCard from "@/components/hms/ApprovalPinCard";
import { HmsPage, HmsPageHeader, HmsStatStrip, HmsStatTile, hmsButton } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getDepartmentLoginsBySlug } from "@/lib/hms/department-logins";
import { listLinkableEmployees } from "@/lib/hms/hr-link";
import { teamWorkload, type PersonWorkload } from "@/lib/hms/my-work";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "My team" };

/** A head of department's own team: add staff, suspend them, reset a password. Owners and admins do this in Settings. */
export default async function TeamPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  // Owners and admins manage every department from Settings; staff have no team to manage.
  if (access.userId && (access.isOwnerOrAdmin || access.canAccessAllDepartments)) redirect(`/hms/${slug}/settings#staff-access-setup`);
  if (access.userId && access.staffLevel === "staff") redirect(access.homePath);

  const logins = access.departmentRole ? (await getDepartmentLoginsBySlug(slug, { includeSuspended: true })).filter((l) => access.departmentRoles.includes(l.departmentRole)) : [];

  const tenant = await getHotelTenantBySlug(slug);
  const service = createServerSupabaseClient();
  const [hrEmployees, workload] = tenant
    ? await Promise.all([
        listLinkableEmployees(service, tenant.id, access.departmentRole),
        teamWorkload(service, tenant.id, logins.filter((l) => l.status === "active").map((l) => l.userId)).catch(() => new Map<string, PersonWorkload>()),
      ])
    : [[], new Map<string, PersonWorkload>()];
  const active = logins.filter((l) => l.status === "active");
  const suspended = logins.length - active.length;
  const loads = active.map((l) => workload.get(l.userId));
  const openWork = loads.reduce((n, w) => n + (w?.housekeeping ?? 0) + (w?.guestRequests ?? 0), 0);
  const actions = loads.reduce((n, w) => n + (w?.actionsLast7Days ?? 0), 0);
  const tempPasswords = active.filter((l) => l.mustChangePassword).length;

  return (
    <HMSLayout slug={slug} requiredSection="team">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={access.roleLabel}
          meaning="team"
          title="My team"
          description="Give each person their own login so every action is tracked to them."
          actions={
            <>
              <Link href={`/hms/${slug}/activity`} className={hmsButton.secondary}>
                <Activity className="h-4 w-4" aria-hidden /> Activity
              </Link>
              <a href="#create-login" className={hmsButton.primary}>
                <UserPlus className="h-4 w-4" aria-hidden /> Add staff
              </a>
            </>
          }
        />
        <HmsStatStrip label="Team at a glance">
          <HmsStatTile label="Active logins" value={active.length} hint={`${active.filter((l) => l.staffLevel === "staff").length} staff, ${active.filter((l) => l.staffLevel === "hod").length} HOD`} icon={Users} meaning="team" />
          <HmsStatTile label="Open work" value={openWork} hint="Rooms and guest requests given out" icon={ClipboardList} meaning="care" />
          <HmsStatTile label="Actions this week" value={actions} hint="Everything your team did in 7 days" icon={Activity} meaning="guests" href={`/hms/${slug}/activity`} />
          <HmsStatTile
            label="Suspended"
            value={suspended}
            hint={tempPasswords > 0 ? `${tempPasswords} still on a temporary password` : "People who have left keep their history"}
            icon={UserX}
            meaning="neutral"
          />
        </HmsStatStrip>
        <DepartmentAccessSetup
          slug={slug}
          initialDepartmentLogins={logins}
          isAdmin={false}
          department={access.departmentRole}
          managedDepartments={access.departmentRoles}
          hrEmployees={hrEmployees}
          outlets={access.outlets ?? []}
          workload={Object.fromEntries(workload)}
          aside={<ApprovalPinCard slug={slug} compact />}
        />
      </HmsPage>
    </HMSLayout>
  );
}
