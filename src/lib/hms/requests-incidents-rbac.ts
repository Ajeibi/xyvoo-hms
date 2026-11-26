import { isAdminLikeRole } from "@/lib/hms/department-access";

export type RequestsIncidentsCapabilities = {
  canCreate: boolean;
  canUpdate: boolean;
  canEscalate: boolean;
  canManageWaitlist: boolean;
  readOnly: boolean;
};

/** Complaints/incidents/waitlist are Front Desk's own responsibility (unlike guest_requests,
 * which routes out to departments) — Front Desk and Manager/Admin get full access; anyone else
 * with visibility into this page (e.g. Accountant) is read-only. */
export function getRequestsIncidentsCapabilities(params: {
  membershipRole: string;
  departmentRoles: readonly string[];
}): RequestsIncidentsCapabilities {
  const admin = isAdminLikeRole(params.membershipRole);
  const roles = params.departmentRoles;
  // Read-only only when every department the person holds is read-only.
  const accountant = roles.length > 0 && roles.every((r) => r === "Accountant" || r === "accountant");
  const manager = admin || roles.some((r) => r === "Manager" || r === "General Manager");
  const frontDesk = roles.some((r) => r === "Front Desk" || r === "front_desk" || r === "Reception");

  const active = (frontDesk || manager) && !accountant;

  return {
    canCreate: active,
    canUpdate: active,
    canEscalate: active,
    canManageWaitlist: active,
    readOnly: !active,
  };
}
