import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { NotInHrCard } from "@/components/hms/hr/NotInHrCard";
import { StaffClient } from "@/components/hms/hr/StaffClient";
import { HrSubNav } from "@/components/hms/hr/hr-ui";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { listEmployees } from "@/lib/hms/hr/hr-employees";
import { loadHrPage } from "@/lib/hms/hr/hr-page";
import { getHrSettings } from "@/lib/hms/hr/hr-settings";
import { shiftLabel } from "@/lib/hms/shifts/duty";
import { listNotInHr } from "@/lib/hms/shifts/hr-link";

export default async function HrStaffPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ new?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ctx = await loadHrPage(slug);
  const header = <HmsPageHeader eyebrow="HR" meaning="team" title="Staff" description="Everyone who works at the hotel, with or without a XYVOO login." />;
  if (!ctx) {
    return (
      <HMSLayout slug={slug} requiredSection="hr">
        <HmsPage>{header}</HmsPage>
      </HMSLayout>
    );
  }
  const [employees, settings, logins, notInHr] = await Promise.all([
    listEmployees(ctx.service, ctx.tenantId),
    getHrSettings(ctx.service, ctx.tenantId),
    getDepartmentLoginsForTenant(ctx.tenantId),
    listNotInHr(ctx.service, ctx.tenantId),
  ]);
  return (
    <HMSLayout slug={slug} requiredSection="hr">
      <HmsPage wide>
        {header}
        <HrSubNav slug={slug} />
        <NotInHrCard
          slug={slug}
          people={notInHr.map((p) => ({ ...p, name: p.name === "Unnamed staff" ? (logins.find((l) => l.userId === p.userId)?.fullName ?? p.name) : p.name, departments: p.departments.map(shiftLabel) }))}
          records={employees.filter((e) => e.status === "active" && !e.userId).map((e) => ({ id: e.id, name: e.fullName, department: e.department }))}
          departments={settings.departments}
        />
        <StaffClient
          slug={slug}
          employees={employees}
          departments={settings.departments}
          logins={logins.map((l) => ({ userId: l.userId, label: `${l.fullName} (${l.departmentRole})` }))}
          startOpen={sp.new === "1"}
        />
      </HmsPage>
    </HMSLayout>
  );
}
