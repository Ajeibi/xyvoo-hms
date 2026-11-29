import { isAdminLikeRole } from "@/lib/hms/department-access";
import type { WoStatus } from "@/lib/hms/maintenance-shared";

export type MaintenanceCapabilities = {
  /** Any member of the hotel can report a fault and add notes. */
  canReport: boolean;
  /** Assign, priority, every status, take rooms out of order, issue parts, manage assets and schedules. */
  canManage: boolean;
  /** Categories, response times and technicians. */
  canConfigure: boolean;
  /**
   * MX-5: start, hold and complete, labour and parts on an order given to the caller's own technician.
   * True for Maintenance Staff and for everyone who can manage; which orders is decided per order by canWorkOrder.
   */
  canWorkOwn: boolean;
};

/**
 * Owners, admins and the Maintenance HOD run Maintenance. A Maintenance Staff login (MX-5) works only the
 * orders given to the technician it is linked to. Everyone else can report faults and add notes.
 */
export function getMaintenanceCapabilities(params: {
  membershipRole: string | null;
  departmentRoles: readonly string[];
  /**
   * HOD or staff within the department; absent means HOD (the codebase's convention for older logins).
   * Every screen and route passes it: leaving it out would hand a Staff login the HOD's rights.
   */
  staffLevel?: "hod" | "staff" | null;
}): MaintenanceCapabilities {
  const admin = isAdminLikeRole(params.membershipRole);
  const maint = params.departmentRoles.includes("Maintenance");
  const head = admin || (maint && params.staffLevel !== "staff");
  return {
    canReport: Boolean(params.membershipRole),
    canManage: head,
    canConfigure: head,
    canWorkOwn: head || maint,
  };
}

/** The statuses a Maintenance Staff login may move its own order to: start (or resume), hold and complete. */
export const OWN_ORDER_STATUSES: readonly WoStatus[] = ["in_progress", "on_hold", "completed"];

/** Whether the caller may work this order (status, labour, parts): a manager always, Staff only on their own. */
export function canWorkOrder(caps: MaintenanceCapabilities, orderTechnicianId: string | null, myTechnicianId: string | null): boolean {
  if (caps.canManage) return true;
  return caps.canWorkOwn && Boolean(myTechnicianId) && orderTechnicianId === myTechnicianId;
}
