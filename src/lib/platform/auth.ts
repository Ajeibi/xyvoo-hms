import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { getPlatformStaff, staffHasRole, type PlatformStaff, type StaffRole } from "@/lib/platform/staff";

/**
 * API guard for /api/platform/*. Every platform route re-checks this itself rather than trusting
 * the page it was called from, the same way every hotel API route re-checks tenant membership.
 * The staff record is read fresh, so a disabled login is refused on its next call.
 */
export async function requirePlatformStaff(minRole: StaffRole = "support") {
  const user = await getSessionUser();
  if (!user) return { error: "Unauthorized" as const, status: 401 as const };

  const staff = await getPlatformStaff(user.id);
  if (!staff || !staffHasRole(staff, minRole)) return { error: "Forbidden" as const, status: 403 as const };

  return { staff, user: { id: staff.userId, email: staff.email }, service: createServerSupabaseClient() };
}

export type { PlatformStaff };
