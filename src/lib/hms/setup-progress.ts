import type { SupabaseClient } from "@supabase/supabase-js";
import type { HotelTenantBySlugRow } from "@/types/hotel-db";
import { isDepartmentSetupSaved } from "@/lib/hms/department-merges-store";

export type SetupProgressKey =
  | "branding"
  | "floor_plan"
  | "room_pricing"
  | "staff_access"
  | "department_setup"
  | "chart_of_accounts"
  | "cashier_controls"
  | "cashier_setup"
  | "fb_setup"
  | "inventory_setup";

export type SetupProgress = Record<SetupProgressKey, boolean>;

function isNonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * Only covers checklist items with a real, checkable backing state — a tenant config value,
 * or at least one row existing in the relevant table. Items that are really just "go review
 * this workflow page" (front desk, reservations, dashboard) have no discrete on/off state and
 * are intentionally left out of this map rather than given a fabricated status.
 */
export async function getSetupProgress(
  service: SupabaseClient,
  tenantId: string,
  tenant: Pick<HotelTenantBySlugRow, "display_name" | "name" | "floor_plan" | "room_types">,
): Promise<SetupProgress> {

  const [{ count: membershipCount }, { count: coaCount }, { count: fbCount }, { count: inventoryCount }, { data: folioSettings }, cashierSettings, departmentSetupSaved] =
    await Promise.all([
      service.schema("hotel").from("memberships").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
      service.schema("hotel").from("chart_of_accounts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
      service.schema("hotel").from("fb_outlets").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
      service
        .schema("hotel")
        .from("inventory_locations")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId),
      // The HMS records cash and card-machine payments; it never takes them. Cashier control is
      // the manager PIN that guards voids, discounts and overrides.
      service.schema("hotel").from("tenant_folio_settings").select("manager_pin_hash").eq("tenant_id", tenantId).maybeSingle(),
      // The Cashier setup is done once its settings have been saved (the table comes with a migration).
      service.schema("hotel").from("cashier_settings").select("configured_at").eq("tenant_id", tenantId).maybeSingle(),
      // Done once an admin has opened and saved the department setup page (a saved "no merges" counts).
      isDepartmentSetupSaved(service, tenantId),
    ]);

  return {
    branding: Boolean(tenant.display_name && tenant.display_name.trim() && tenant.display_name !== tenant.name),
    floor_plan: isNonEmptyArray(tenant.floor_plan),
    room_pricing: isNonEmptyArray(tenant.room_types),
    staff_access: (membershipCount ?? 0) > 1,
    department_setup: departmentSetupSaved,
    chart_of_accounts: (coaCount ?? 0) > 0,
    cashier_controls: Boolean(folioSettings?.manager_pin_hash),
    cashier_setup: Boolean(cashierSettings.data?.configured_at),
    fb_setup: (fbCount ?? 0) > 0,
    inventory_setup: (inventoryCount ?? 0) > 0,
  };
}
