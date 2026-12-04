import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { FbRestaurantBarShell } from "@/components/hms/fb/FbRestaurantBarShell";
import { RoomServiceSettingsClient } from "@/components/hms/fb/RoomServiceSettingsClient";
import { getHmsAccessContext } from "@/lib/hms/access";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { listRoomsForSetup } from "@/lib/hms/room-orders/setup";
import { getRoomOrderSettings } from "@/lib/hms/room-orders/settings";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Room service settings" };

/** Restaurant & Bar settings → Room service (docs/HMS_ROOM_SERVICE_PLAN.md, RS-8). */
export default async function RoomServiceSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  if (!tenant) {
    return (
      <HMSLayout slug={slug} requiredSection="restaurant-bar-settings">
        <p className="p-8 text-base text-slate-600">Property not found.</p>
      </HMSLayout>
    );
  }

  const db = createServerSupabaseClient();
  const [settings, outletsRes, rooms, probe] = await Promise.all([
    getRoomOrderSettings(db, tenant.id),
    db.schema("hotel").from("fb_outlets").select("id,name,outlet_type,is_active").eq("tenant_id", tenant.id).order("name"),
    listRoomsForSetup(db, tenant.id),
    db.schema("hotel").from("room_order_settings").select("tenant_id").eq("tenant_id", tenant.id).limit(1),
  ]);

  return (
    <HMSLayout slug={slug} requiredSection="restaurant-bar-settings">
      <FbRestaurantBarShell slug={slug} tenantId={tenant.id} observerMode={access.canAccessAllDepartments} showDepartmentNav={access.canAccessAllDepartments}>
        <RoomServiceSettingsClient
          slug={slug}
          currency={normalizePricingSetup(tenant.pricing_setup).currency}
          initial={settings}
          outlets={(outletsRes.data ?? []) as { id: string; name: string; outlet_type: string; is_active: boolean }[]}
          rooms={rooms}
          canConfigure={isAdminLikeRole(access.role ?? "")}
          migrationMissing={Boolean(probe.error)}
        />
      </FbRestaurantBarShell>
    </HMSLayout>
  );
}
