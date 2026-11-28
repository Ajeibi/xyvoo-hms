import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { loadOutlet, type OutletRow } from "@/lib/hms/outlets";
import { isOutletId, outletKey } from "@/lib/hms/outlet-keys";
import type { HmsAccessContext } from "@/lib/hms/access";

/*
 * The per-outlet check. The "outlet" section only says a person has *some* point of sale; every outlet page and
 * route must also check they hold *this* one, or the kiosk login could open the book shop. Owners and
 * full-access admins hold every outlet. A paused outlet: its HOD reads only, its staff are refused.
 */

type Holder = { role: string | null; departmentRole: string | null; departmentRoles: readonly string[] };

/** Whether this person holds the outlet (their own department, or one their department absorbs). */
export function holdsOutlet(who: Holder, outletId: string): boolean {
  return hasFullHotelAccess(who.role, who.departmentRole) || who.departmentRoles.includes(outletKey(outletId));
}

/** For pages: the outlet when the person may open it, else null (the page then redirects home). */
export async function outletForPage(access: HmsAccessContext, tenantId: string, outletId: string): Promise<OutletRow | null> {
  if (!isOutletId(outletId) || !access.userId) return null;
  if (!holdsOutlet(access, outletId)) return null;
  const outlet = await loadOutlet(tenantId, outletId);
  if (!outlet) return null;
  if (outlet.status === "paused" && !access.canAccessAllDepartments && access.staffLevel === "staff") return null;
  return outlet;
}

/**
 * For routes: a hotel member who holds the outlet. `write: true` also refuses a paused outlet (no sales,
 * purchases or changes while paused), except for an owner or full-access admin, who manages it from Settings.
 */
export async function requireOutletApi(slug: string, outletId: string, options: { write?: boolean } = {}) {
  const auth = await requireHotelApiMember(slug);
  // `auth.error` too: with `in` alone TypeScript also lets the signed-in result through here, and callers lose `outlet`.
  if ("error" in auth && auth.error) return auth;
  if (!isOutletId(outletId)) return { error: "Unknown point of sale." as const, status: 404 as const };
  const outlet = await loadOutlet(auth.tenant.id, outletId, auth.service);
  if (!outlet) return { error: "Unknown point of sale." as const, status: 404 as const };
  if (!holdsOutlet(auth, outletId)) return { error: "This point of sale isn't yours." as const, status: 403 as const };
  const full = hasFullHotelAccess(auth.role, auth.departmentRole);
  if (outlet.status === "paused" && !full) {
    if (auth.staffLevel === "staff") return { error: "This point of sale is paused." as const, status: 403 as const };
    if (options.write) return { error: "This point of sale is paused. Nothing can be changed until it is switched back on." as const, status: 409 as const };
  }
  return { ...auth, outlet };
}
