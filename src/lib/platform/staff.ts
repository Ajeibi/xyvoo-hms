import { cache } from "react";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/supabase/auth-server";

import { isStaffRole, staffHasRole, type StaffRole } from "@/lib/platform/staff-roles";

export { STAFF_ROLES, STAFF_ROLE_LABELS, staffHasRole, type StaffRole } from "@/lib/platform/staff-roles";

export type PlatformStaff = {
  userId: string;
  email: string;
  fullName: string;
  role: StaffRole;
};

/**
 * The active staff record for a login, or null. Read fresh from the database on every call, so a
 * disabled or demoted staff member loses access on their next request, not at token refresh.
 */
export async function getPlatformStaff(userId: string): Promise<PlatformStaff | null> {
  const { data, error } = await createServerSupabaseClient()
    .from("platform_staff")
    .select("user_id, email, full_name, role, status")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data || data.status !== "active" || !isStaffRole(data.role)) return null;
  return { userId: data.user_id, email: data.email, fullName: data.full_name || "", role: data.role };
}

/** The signed-in staff member for this render, or null (not signed in, or not active staff). */
export const getSignedInStaff = cache(async (): Promise<PlatformStaff | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  return getPlatformStaff(user.id);
});

/**
 * Page guard for /admin. Every admin page calls this itself: a layout does not re-run when
 * moving between pages inside it, so the layout's check alone would let a disabled login keep
 * browsing. Sends anyone else to the staff sign-in.
 */
export async function requireStaffPage(minRole: StaffRole = "support"): Promise<PlatformStaff> {
  const staff = await getSignedInStaff();
  if (!staff) redirect("/admin/login");
  if (!staffHasRole(staff, minRole)) redirect("/admin?notice=forbidden");
  return staff;
}

/** A /admin path to return to after signing in; anything else falls back to the overview. */
export function safeAdminPath(value: unknown): string {
  if (typeof value !== "string") return "/admin";
  if (!value.startsWith("/admin") || value.startsWith("//") || value.startsWith("/admin/login")) return "/admin";
  if (/[\\\s]/.test(value)) return "/admin";
  return value;
}

export type PlatformAuditInput = {
  actor: Pick<PlatformStaff, "userId" | "email">;
  action: string;
  tenantId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
};

/** Records a staff action. Never throws: a failed log line must not undo the action itself. */
export async function writePlatformAudit(input: PlatformAuditInput) {
  const { error } = await createServerSupabaseClient()
    .from("platform_audit_log")
    .insert({
      actor_user_id: input.actor.userId,
      actor_email: input.actor.email,
      action: input.action,
      tenant_id: input.tenantId ?? null,
      entity_type: input.entityType ?? null,
      entity_id: input.entityId ?? null,
      before: input.before ?? null,
      after: input.after ?? null,
      ip: input.ip ?? null,
    });
  if (error) console.error("[platform audit]", input.action, error.message);
}

/** The caller's IP as the proxy in front of us reports it, for the audit log. */
export function requestIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
}
