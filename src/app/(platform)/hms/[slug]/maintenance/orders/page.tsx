import type { Metadata } from "next";
import { Suspense } from "react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { MaintenanceSubNav } from "@/components/hms/maintenance/maint-ui";
import { WorkOrdersClient } from "@/components/hms/maintenance/WorkOrdersClient";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { listWorkOrders } from "@/lib/hms/maintenance-orders";
import { loadChoices, loadOfflineBundle } from "@/lib/hms/maintenance-page";
import { MaintenanceOfflineSaver } from "@/components/hms/maintenance/MaintenanceOfflineSaver";
import { getMaintenanceCapabilities } from "@/lib/hms/maintenance-rbac";
import { technicianIdForUser } from "@/lib/hms/maintenance-settings";
import { WO_PRIORITIES, WO_STATUSES } from "@/lib/hms/maintenance-shared";
import { createServerSupabaseClient } from "@/lib/supabase/server";

type SP = { view?: string; status?: string; priority?: string; technicianId?: string; q?: string; new?: string; roomUnitId?: string; title?: string; assetId?: string };

// The tab title follows the page heading: "My jobs" whenever the list is the caller's own jobs (same rule as below).
export async function generateMetadata({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const caps = getMaintenanceCapabilities({ membershipRole: access.role, departmentRoles: access.departmentRoles, staffLevel: access.staffLevel });
  if (!tenant || !caps.canWorkOwn || (caps.canManage && sp.view !== "mine")) return { title: "Work orders" };
  const mine = await technicianIdForUser(createServerSupabaseClient(), tenant.id, access.userId);
  return { title: mine ? "My jobs" : "Work orders" };
}

export default async function MaintenanceOrdersPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const caps = getMaintenanceCapabilities({ membershipRole: access.role, departmentRoles: access.departmentRoles, staffLevel: access.staffLevel });

  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="maintenance">
        <HmsPage>
          <HmsPageHeader eyebrow="Maintenance" meaning="care" title="Work orders" description="Hotel not found." />
        </HmsPage>
      </HMSLayout>
    );
  }

  const service = createServerSupabaseClient();
  const status = sp.status && (sp.status === "open" || sp.status === "all" || (WO_STATUSES as readonly string[]).includes(sp.status)) ? sp.status : "open";
  const priority = sp.priority && (WO_PRIORITIES as readonly string[]).includes(sp.priority) ? sp.priority : "";
  // MX-5/MX-6: the caller's own technician (a Staff login, or a HOD who also takes jobs).
  const isStaff = caps.canWorkOwn && !caps.canManage;
  const myTechnicianId = caps.canWorkOwn ? await technicianIdForUser(service, tenant.id, access.userId) : null;
  // A linked Staff login always lands on My jobs; a linked HOD or manager picks it with the "My jobs" switch.
  const view: "mine" | "all" = myTechnicianId && (isStaff || sp.view === "mine") ? "mine" : "all";
  const [orders, choices, bundle] = await Promise.all([
    view === "mine"
      ? listWorkOrders(service, tenant.id, { status: "open", limit: 300 })
      : listWorkOrders(service, tenant.id, {
          status: status as never,
          priority: priority ? (priority as never) : undefined,
          technicianId: sp.technicianId || undefined,
          search: sp.q || undefined,
        }),
    loadChoices(service, tenant.id),
    // MX-6: a Staff login's device keeps its own orders plus the unassigned ones.
    loadOfflineBundle(service, tenant.id, caps.canManage, isStaff ? { technicianId: myTechnicianId } : undefined),
  ]);

  return (
    <HMSLayout slug={slug} requiredSection="maintenance">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Maintenance"
          meaning="care"
          title={view === "mine" ? "My jobs" : "Work orders"}
          description={view === "mine" ? "The jobs given to you, overdue and urgent first." : "Every fault, who has it, and when it is due. Overdue jobs come first."}
        />
        <MaintenanceSubNav slug={slug} />
        <MaintenanceOfflineSaver slug={slug} bundle={bundle} />
        <Suspense>
          <WorkOrdersClient
            slug={slug}
            orders={orders}
            rooms={choices.rooms}
            assets={choices.assets}
            categories={choices.categories}
            technicians={choices.technicians.filter((t) => t.active)}
            canManage={caps.canManage}
            isStaff={isStaff}
            myTechnicianId={myTechnicianId}
            view={view}
            filter={{ status, priority, technicianId: sp.technicianId ?? "", q: sp.q ?? "" }}
            openNew={sp.new === "1"}
            defaults={sp.new === "1" ? { roomUnitId: sp.roomUnitId, title: sp.title, assetId: sp.assetId } : undefined}
          />
        </Suspense>
      </HmsPage>
    </HMSLayout>
  );
}
