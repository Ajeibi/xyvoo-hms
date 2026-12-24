/*
 * The departments that work in shifts, and how each one's shift works. Shared by the server and the screens.
 *
 * - A money department's shift holds a cash drawer: it starts with counting the float and ends with counting the
 *   drawer (the Cashier's engine). Its mode can't be set lower than Required.
 * - Every other department has a duty shift: on or off, with a handover note at the end.
 * Accounts, managers and admin have no shift of their own; an admin can still start one in any department to cover.
 */

export type ShiftMode = "required" | "optional" | "off";
export type ShiftDepartment = "frontdesk" | "cashier" | "fb" | "kitchen" | "store" | "housekeeping" | "maintenance" | "events";

export type ShiftDepartmentInfo = {
  key: ShiftDepartment;
  label: string;
  /** The shift holds a cash drawer. */
  money: boolean;
  /** Department roles (memberships.department_role) that work in this department. */
  roles: readonly string[];
  defaultMode: ShiftMode;
  /** Where a money shift is opened and counted. */
  moneyPath?: (slug: string) => string;
};

export const SHIFT_DEPARTMENTS: readonly ShiftDepartmentInfo[] = [
  { key: "frontdesk", label: "Front Desk", money: true, roles: ["Front Desk"], defaultMode: "required", moneyPath: (slug) => `/hms/${slug}/frontdesk/shift` },
  { key: "cashier", label: "Cashier", money: true, roles: ["Cashier"], defaultMode: "required", moneyPath: (slug) => `/hms/${slug}/cashier/shifts` },
  { key: "events", label: "Events", money: true, roles: ["Events"], defaultMode: "required", moneyPath: (slug) => `/hms/${slug}/events/shift` },
  { key: "fb", label: "Food & Beverage", money: false, roles: ["F&B Staff"], defaultMode: "optional" },
  { key: "kitchen", label: "Kitchen", money: false, roles: ["Kitchen"], defaultMode: "optional" },
  { key: "store", label: "Store", money: false, roles: ["Store / Inventory"], defaultMode: "optional" },
  { key: "housekeeping", label: "Housekeeping", money: false, roles: ["Housekeeping", "Housekeeping Inspector"], defaultMode: "optional" },
  { key: "maintenance", label: "Maintenance", money: false, roles: ["Maintenance"], defaultMode: "optional" },
];

export const SHIFT_MODES: readonly { value: ShiftMode; label: string; hint: string }[] = [
  { value: "required", label: "Required", hint: "Staff are asked to start their shift; money actions wait until they do." },
  { value: "optional", label: "Optional", hint: "Staff are reminded once; they can work without one." },
  { value: "off", label: "Off", hint: "No shift button for this department." },
];

export function shiftDepartment(key: string | null | undefined): ShiftDepartmentInfo | null {
  return SHIFT_DEPARTMENTS.find((d) => d.key === key) ?? null;
}

export function isShiftDepartment(key: string): key is ShiftDepartment {
  return SHIFT_DEPARTMENTS.some((d) => d.key === key);
}

/** The hotel's modes, filled in with defaults; a money department is never below Required. */
export function resolveModes(saved: Partial<Record<string, string>> | null | undefined): Record<ShiftDepartment, ShiftMode> {
  const out = {} as Record<ShiftDepartment, ShiftMode>;
  for (const d of SHIFT_DEPARTMENTS) {
    const v = saved?.[d.key];
    const mode: ShiftMode = v === "required" || v === "optional" || v === "off" ? v : d.defaultMode;
    out[d.key] = d.money ? "required" : mode;
  }
  return out;
}

/** The shift departments a person works in, from their department roles. */
export function departmentsForRoles(departmentRoles: readonly string[]): ShiftDepartment[] {
  return SHIFT_DEPARTMENTS.filter((d) => d.roles.some((r) => departmentRoles.includes(r))).map((d) => d.key);
}

export function hoursBetween(fromIso: string, to: Date = new Date()): number {
  return (to.getTime() - new Date(fromIso).getTime()) / 3_600_000;
}
