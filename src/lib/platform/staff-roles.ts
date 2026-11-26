/** XYVOO staff roles, lowest first. A higher role can do everything a lower one can.
 * Kept apart from staff.ts (server-only) so the console's client components can use it. */
export const STAFF_ROLES = ["support", "onboarding", "admin", "owner"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  support: "Support",
  onboarding: "Onboarding",
  admin: "Admin",
  owner: "Owner",
};

export function staffHasRole(staff: { role: StaffRole }, minRole: StaffRole) {
  return STAFF_ROLES.indexOf(staff.role) >= STAFF_ROLES.indexOf(minRole);
}

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && (STAFF_ROLES as readonly string[]).includes(value);
}
