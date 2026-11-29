import Link from "next/link";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader, hmsButton } from "@/components/hms/hms-ui";
import { MaintenanceSubNav } from "@/components/hms/maintenance/maint-ui";
import { WorkOrderDetailClient } from "@/components/hms/maintenance/WorkOrderDetailClient";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { listItems, listLocations } from "@/lib/hms/inventory-items";
import { getWorkOrder } from "@/lib/hms/maintenance-orders";
import { listTechnicians, technicianIdForUser } from "@/lib/hms/maintenance-settings";
import { canWorkOrder, getMaintenanceCapabilities } from "@/lib/hms/maintenance-rbac";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export default async function MaintenanceOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<{ finish?: string }>;
}) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const caps = getMaintenanceCapabilities({ membershipRole: access.role, departmentRoles: access.departmentRoles, staffLevel: access.staffLevel });
  const service = createServerSupabaseClient();
  const detail = tenant ? await getWorkOrder(service, tenant.id, id) : null;

  if (!tenant || !detail) {
    return (
      <HMSLayout slug={slug} requiredSection="maintenance">
        <HmsPage>
          <HmsPageHeader eyebrow="Maintenance" meaning="care" title="Work order not found" actions={<Link href={`/hms/${slug}/maintenance/orders`} className={hmsButton.secondary}>Back to work orders</Link>} />
        </HmsPage>
      </HMSLayout>
    );
  }

  const { workOrder: wo } = detail;
  // MX-5: a Maintenance Staff login works this order only when it is given to their own technician.
  const myTechnicianId = caps.canWorkOwn && !caps.canManage ? await technicianIdForUser(service, tenant.id, access.userId) : null;
  const canWork = canWorkOrder(caps, wo.technicianId, myTechnicianId);
  const [technicians, items, stores, blocks, unit, guestRequest] = await Promise.all([
    listTechnicians(service, tenant.id, { activeOnly: true }),
    canWork ? listItems(service, tenant.id, { activeOnly: true, excludeFixedAssets: true }) : Promise.resolve([]),
    canWork ? listLocations(service, tenant.id) : Promise.resolve([]),
    wo.roomUnitId && !wo.roomBlockId
      ? service.schema("hotel").from("room_blocks").select("id, reason, start_at").eq("tenant_id", tenant.id).eq("room_unit_id", wo.roomUnitId).eq("active", true).neq("block_type", "soft")
      : Promise.resolve({ data: [] }),
    wo.roomUnitId ? service.schema("hotel").from("room_units").select("status").eq("id", wo.roomUnitId).maybeSingle() : Promise.resolve({ data: null }),
    // MX-4: an order raised from a guest request shows where it came from.
    wo.source === "guest"
      ? service.schema("hotel").from("guest_requests").select("id, request_type, status").eq("tenant_id", tenant.id).eq("work_order_id", wo.id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const fromRequest = guestRequest.data as { id: string; request_type: string; status: string } | null;

  return (
    <HMSLayout slug={slug} requiredSection="maintenance">
      <HmsPage>
        <HmsPageHeader
          eyebrow="Maintenance"
          meaning="care"
          title={wo.woNumber}
          description={
            fromRequest
              ? `From guest request: ${fromRequest.request_type}. Completing this order closes the guest's request.`
              : "Everything about this job in one place."
          }
          actions={
            <>
              {fromRequest ? (
                <Link href={`/hms/${slug}/frontdesk/guest-services?q=${encodeURIComponent(fromRequest.id.slice(0, 8))}`} className={hmsButton.secondary}>
                  Open the guest request
                </Link>
              ) : null}
              <Link href={`/hms/${slug}/maintenance/orders`} className={hmsButton.secondary}>
                All work orders
              </Link>
            </>
          }
        />
        <MaintenanceSubNav slug={slug} />
        <WorkOrderDetailClient
          slug={slug}
          wo={wo}
          events={detail.events}
          parts={detail.parts}
          technicians={technicians}
          items={items.map((i) => ({ id: String(i.id), label: `${i.name} (${i.sku})` }))}
          stores={stores.map((s) => ({ id: String(s.id), label: String(s.name) }))}
          adoptable={((blocks.data ?? []) as { id: string; reason: string; start_at: string }[]).map((b) => ({ id: b.id, reason: b.reason, since: b.start_at }))}
          roomStatus={(unit.data as { status?: string } | null)?.status ?? null}
          currency={normalizePricingSetup(tenant.pricing_setup).currency}
          canManage={caps.canManage}
          canWork={canWork}
          staffLogin={caps.canWorkOwn && !caps.canManage ? { linked: Boolean(myTechnicianId) } : null}
          startFinishing={sp.finish === "1" && canWork}
        />
      </HmsPage>
    </HMSLayout>
  );
}
