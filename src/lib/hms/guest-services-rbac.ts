import { isAdminLikeRole } from "@/lib/hms/department-access";

export type GuestServicesRoleCapabilities = {
  canView: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canPostFolio: boolean;
  canViewManagerNotes: boolean;
  /** When set, list/detail only rows assigned to one of these department slugs (lowercase). Null: every row. */
  departmentScopes: string[] | null;
  readOnly: boolean;
};

/** Map department role to guest_requests.department filter (lowercase slug). */
export function departmentScopeForRole(departmentRole: string | null): string | null {
  if (!departmentRole) return null;
  const r = departmentRole.trim();
  if (r === "Housekeeping" || r === "housekeeping") return "housekeeping";
  if (r === "Maintenance" || r === "maintenance") return "maintenance";
  if (r === "F&B Staff" || r === "Kitchen") return "food_beverage";
  return null;
}

/**
 * The department slugs a person's departments map to: null (every row) for front desk or when none of
 * their departments maps to one, otherwise one slug per department they hold.
 */
export function departmentScopesForRoles(departmentRoles: readonly string[]): string[] | null {
  if (departmentRoles.some(rLikeFrontDesk)) return null;
  const scopes = [...new Set(departmentRoles.map(departmentScopeForRole).filter((s): s is string => s !== null))];
  return scopes.length ? scopes : null;
}

/**
 * `membershipRole` (owner/admin/staff, from `hotel.memberships.role`) and `departmentRole`
 * (e.g. "Front Desk", "Housekeeping", from the user's `department_role` metadata) live in two
 * different role spaces — both must be passed explicitly. Passing only the membership role
 * (as every call site here used to) makes every non-admin staff account fail every check,
 * since "staff" never matches "Front Desk", "Manager", or any department scope.
 */
export function getGuestServicesCapabilities(params: {
  membershipRole: string;
  departmentRoles: readonly string[];
}): GuestServicesRoleCapabilities {
  const admin = isAdminLikeRole(params.membershipRole);
  const roles = params.departmentRoles;
  // Read-only only when every department the person holds is read-only.
  const accountant = roles.length > 0 && roles.every((r) => r === "Accountant" || r === "accountant");
  const manager = admin || roles.some((r) => r === "Manager" || r === "manager" || r === "General Manager");
  const frontDesk = roles.some(rLikeFrontDesk);
  const scopes = departmentScopesForRoles(roles) ?? [];
  // Front desk and managers see every row; anyone else sees the rows of each department they hold (none mapped: every row, as before).
  const unrestricted = accountant || frontDesk || manager || scopes.length === 0;

  return {
    canView: true,
    canCreate: (frontDesk || manager) && !accountant,
    canUpdate: (frontDesk || manager || scopes.length > 0) && !accountant,
    canPostFolio: (frontDesk || manager) && !accountant,
    canViewManagerNotes: manager || admin,
    departmentScopes: unrestricted ? null : scopes,
    readOnly: accountant,
  };
}

function rLikeFrontDesk(departmentRole: string) {
  return departmentRole === "Front Desk" || departmentRole === "front_desk" || departmentRole === "Reception";
}
