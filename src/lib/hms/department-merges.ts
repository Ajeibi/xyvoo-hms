import {
  DEPARTMENT_ROLE_SCOPES,
  getDepartmentScopeDefinition,
  hasFullHotelAccess,
  type HmsNavItem,
  type HmsSectionKey,
} from "@/lib/hms/department-access";
import { departmentLabel, isOutletKey, type OutletLookup } from "@/lib/hms/outlet-keys";

/*
 * Department merge: a small hotel lets one department (the HOST) also handle the work of others (the ABSORBED).
 * A person's EFFECTIVE DEPARTMENTS are their own plus every department their own absorbs. Everything that
 * decides what someone may see or do reads that list, computed on the server from the membership and the
 * hotel's setting, never from the request. Merges do not chain: if A absorbs B and B absorbs C, A does not get C.
 *
 * This file is pure (no server imports) so the admin screen can use it too. The loader and saver are in
 * department-merges-store.ts.
 */

export type DepartmentMerge = { host: string; absorbed: string };

export const HOUSEKEEPING_INSPECTOR = "Housekeeping Inspector";

/** Every department a merge can name (the keys of the department scopes). */
export const MERGEABLE_DEPARTMENTS: string[] = Object.keys(DEPARTMENT_ROLE_SCOPES);

/** Departments offered as absorbable by default. The inspector is kept apart so nobody passes their own cleaning. */
export const DEFAULT_ABSORBABLE_DEPARTMENTS: string[] = MERGEABLE_DEPARTMENTS.filter((d) => d !== HOUSEKEEPING_INSPECTOR);

/** A built-in department, or a point of sale key (`outlet:<id>`; the server checks the outlet is this hotel's). */
export const isMergeableDepartment = (value: string) => MERGEABLE_DEPARTMENTS.includes(value) || isOutletKey(value);

/**
 * Cleans a list of merges: unknown departments, self-merges and duplicates are dropped. Pure, so the
 * loader, the saver and the admin screen all agree on what a valid list is.
 */
export function normalizeMerges(merges: readonly DepartmentMerge[]): DepartmentMerge[] {
  const seen = new Set<string>();
  const out: DepartmentMerge[] = [];
  for (const m of merges) {
    if (!isMergeableDepartment(m.host) || !isMergeableDepartment(m.absorbed) || m.host === m.absorbed) continue;
    const key = `${m.host}\u0000${m.absorbed}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ host: m.host, absorbed: m.absorbed });
  }
  return out;
}

/** The ordered departments a person holds: their own first, then what their own department absorbs. Not chained. */
export function effectiveDepartments(ownDepartment: string | null | undefined, merges: readonly DepartmentMerge[]): string[] {
  const own = ownDepartment?.trim();
  if (!own) return [];
  const list = [own];
  for (const m of merges) {
    if (m.host === own && m.absorbed !== own && !list.includes(m.absorbed)) list.push(m.absorbed);
  }
  return list;
}

/** Whether the person holds department `department` (their own or an absorbed one). */
export function holdsDepartment(departments: readonly string[], department: string): boolean {
  return departments.includes(department);
}

/** Whether the person holds at least one of these departments. */
export function holdsAnyDepartment(departments: readonly string[], wanted: readonly string[]): boolean {
  return wanted.some((d) => departments.includes(d));
}

/** The departments whose people also hold `department`: the department itself plus every host that absorbs it. */
export function departmentsHandling(department: string, merges: readonly DepartmentMerge[]): string[] {
  const out = [department];
  for (const m of merges) if (m.absorbed === department && !out.includes(m.host)) out.push(m.host);
  return out;
}

/**
 * Whether a person reaches at least one of `sections`, the rule every API route and screen shares: owners and
 * full-access admins reach everything; anyone else only the sections of the departments they hold (merges included).
 */
export function reachesAnySection(
  person: { membershipRole: string | null; departmentRole: string | null; departmentRoles: readonly string[] },
  sections: readonly HmsSectionKey[],
  outlets?: OutletLookup,
): boolean {
  if (hasFullHotelAccess(person.membershipRole, person.departmentRole)) return true;
  const allowed = sectionsForDepartments(person.departmentRoles, outlets);
  return sections.some((s) => allowed.includes(s));
}

/** The union of every effective department's own sections. */
export function sectionsForDepartments(departments: readonly string[], outlets?: OutletLookup): HmsSectionKey[] {
  const out = new Set<HmsSectionKey>();
  for (const d of departments) for (const s of getDepartmentScopeDefinition(d, outlets)?.allowedSections ?? []) out.add(s);
  return [...out];
}

/**
 * The menu for a person's departments, own department first. Someone with one department gets exactly the
 * items they always had (no group). With more, each item carries its department's name as `group` and an item
 * that several departments share (Notifications) appears once, under the first.
 */
export function navForDepartments(slug: string, departments: readonly string[], outlets?: OutletLookup): HmsNavItem[] {
  const defs = departments.map((d) => getDepartmentScopeDefinition(d, outlets)).filter((d) => d !== null);
  if (defs.length <= 1) return defs[0]?.navItems(slug) ?? [];
  const seenPaths = new Set<string>();
  const out: HmsNavItem[] = [];
  for (const def of defs) {
    for (const item of def.navItems(slug)) {
      if (seenPaths.has(item.path)) continue;
      seenPaths.add(item.path);
      out.push({ ...item, group: def.roleLabel });
    }
  }
  return out;
}

/** Whether every effective department is one of `set` (for restrictions that apply only when all of them do). */
export function everyDepartmentIn(departments: readonly string[], set: readonly string[]): boolean {
  return departments.length > 0 && departments.every((d) => set.includes(d));
}

// ---------------------------------------------------------------------------------------------------------------
// Presets, warnings and plain-words effects for the admin screen.

export const MERGE_PRESETS: { key: "large" | "small"; label: string; description: string; merges: DepartmentMerge[] }[] = [
  { key: "large", label: "Large hotel", description: "Every department stands on its own. No merges.", merges: [] },
  {
    key: "small",
    label: "Small hotel",
    description: "Front Desk also handles Housekeeping and Cashier; Kitchen also handles F&B Staff; Store / Inventory also handles Procurement.",
    merges: [
      { host: "Front Desk", absorbed: "Housekeeping" },
      { host: "Front Desk", absorbed: "Cashier" },
      { host: "Kitchen", absorbed: "F&B Staff" },
      { host: "Store / Inventory", absorbed: "Procurement" },
    ],
  },
];

const CASH_TAKERS = ["Cashier", "Front Desk", "F&B Staff", "Events"];

export type MergeWarning = { host: string; message: string };

/** Warnings that never block a save. One per problem per host, so the screen can show them next to the host's row. */
export function mergeWarnings(merges: readonly DepartmentMerge[], outlets?: OutletLookup): MergeWarning[] {
  const out: MergeWarning[] = [];
  for (const host of new Set(merges.map((m) => m.host))) {
    const held = effectiveDepartments(host, merges);
    const hostName = departmentLabel(host, outlets);
    // A point of sale takes cash at its till like the built-in cash takers.
    const takesCash = (d: string) => CASH_TAKERS.includes(d) || isOutletKey(d);
    if (held.includes("Accounts") && held.some(takesCash)) {
      out.push({
        host,
        message: `${hostName} staff could take cash and also accept a cash-up. The system still stops anyone accepting their own cash-up, but the same small team now both takes and checks the money.`,
      });
    }
    if (held.includes("Housekeeping") && held.includes(HOUSEKEEPING_INSPECTOR)) {
      out.push({
        host,
        message: `${hostName} staff would both clean and inspect rooms. The system will not let someone pass a room they cleaned themselves, so another person must always inspect.`,
      });
    }
    const cashHolders = held.filter(takesCash);
    if (cashHolders.length > 1) {
      out.push({ host, message: `${hostName} staff hold ${cashHolders.map((d) => departmentLabel(d, outlets)).join(", ")} together: they get one cash float per shift; payments stay tagged by where they came from.` });
    }
  }
  return out;
}

function sectionLabels(department: string, outlets?: OutletLookup): string[] {
  switch (department) {
    case "Housekeeping":
      return ["Housekeeping tasks", "history", "lost & found", "guest requests"];
    case "Housekeeping Inspector":
      return ["room inspections"];
    case "Cashier":
      return ["Cashier shifts", "folios and receipts", "cash-ups"];
    case "Accounts":
      return ["the ledger and accounts screens", "cash-up review"];
    case "F&B Staff":
      return ["the restaurant and bar POS", "orders and tables"];
    case "Kitchen":
      return ["the kitchen board", "the menu"];
    case "Maintenance":
      return ["maintenance work orders"];
    case "Procurement":
      return ["purchase orders and vendors"];
    case "Store / Inventory":
      return ["stock, receiving and counts"];
    case "HR Manager":
      return ["HR"];
    case "Events":
      return ["hall bookings and event payments"];
    case "Front Desk":
      return ["arrivals, reservations and check-out"];
    default:
      return isOutletKey(department) ? [`the ${departmentLabel(department, outlets)} till, stock and reports`] : [department];
  }
}

/** "Front Desk staff will also see: Housekeeping tasks, Cashier shifts…" for one host, or null when it absorbs nothing. */
export function describeMergeEffect(host: string, merges: readonly DepartmentMerge[], outlets?: OutletLookup): string | null {
  const absorbed = effectiveDepartments(host, merges).slice(1);
  if (absorbed.length === 0) return null;
  const items = absorbed.flatMap((d) => sectionLabels(d, outlets));
  return `${departmentLabel(host, outlets)} staff will also see: ${items.join(", ")}.`;
}
