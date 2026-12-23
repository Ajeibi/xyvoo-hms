import type { SessionUser } from "@/lib/supabase/auth-server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HotelTenantBySlugRow } from "@/types";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { assertFbCapability, getFbCapabilities, type FbRoleCapabilities } from "@/lib/hms/fb-rbac";
import { fbOutletScopeFor, scopedFbCapabilities, type FbOutletScope } from "@/lib/hms/fb-outlet-scope";

export type FbApiAuth = {
  user: SessionUser;
  tenant: HotelTenantBySlugRow;
  service: SupabaseClient;
  role: string;
  departmentRole: string | null;
  /** Who is at the screen (the PIN-switched person, if any), by name. */
  actorName: string;
  capabilities: FbRoleCapabilities;
  /** The F&B outlets a Bar / food point-of-sale login is limited to; null = no limit (outlets plan, Phase 9). */
  outletScope: FbOutletScope | null;
};

export type FbApiError = { error: string; status: number };

/**
 * `outletAware`: the route limits what it reads and changes to `outletScope`. Any other route refuses a
 * point-of-sale login outright, so a route added later can never leak another outlet's data by mistake.
 */
export async function requireFbApi(slug: string, options: { outletAware?: boolean } = {}): Promise<FbApiAuth | FbApiError> {
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) {
    return { error: auth.error ?? "Forbidden", status: auth.status ?? 403 };
  }

  // From the membership (the login's own metadata can be edited by the user, so it isn't trusted).
  const departmentRole = auth.departmentRole;

  const outletScope = await fbOutletScopeFor(auth.service, auth.tenant.id, auth);
  if (outletScope && !options.outletAware) {
    return { error: "This isn't available to a point-of-sale login.", status: 403 };
  }
  const capabilities = outletScope ? scopedFbCapabilities(outletScope) : getFbCapabilities(auth.role, auth.departmentRoles);

  return {
    user: auth.user,
    tenant: auth.tenant,
    service: auth.service,
    role: auth.role,
    departmentRole,
    actorName: auth.actor.name,
    capabilities,
    outletScope,
  };
}

export function fbForbidden(caps: FbRoleCapabilities, key: Parameters<typeof assertFbCapability>[1]) {
  const msg = assertFbCapability(caps, key);
  if (msg) return { error: msg, status: 403 as const };
  return null;
}
