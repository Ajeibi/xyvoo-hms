/*
 * Points of sale (outlets) a hotel creates itself. A login of an outlet holds the department text
 * `outlet:<outlet id>` on hotel.memberships.department_role, so merges, HOD-only actions, approvals and the
 * activity log treat it like any other department. Anything that compares the department with a fixed name
 * (for example "Accounts") never matches an outlet key, so an outlet login is refused there by default.
 *
 * Pure (no server imports): the admin screens, the menu and the server all use it. The loaders are in outlets.ts.
 * Plan: docs/HMS_OUTLETS_PLAN.md.
 */

export const OUTLET_KEY_PREFIX = "outlet:";

export type OutletTemplate = "retail" | "service" | "fnb";
export type OutletStatus = "active" | "paused";
export type OutletBuyingMode = "own" | "hotel";
export type OutletBooksMode = "hotel" | "separate";

/** What the menu, labels and access checks need to know about an outlet. */
export type OutletInfo = { id: string; name: string; template: OutletTemplate; status: OutletStatus };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const outletKey = (outletId: string) => `${OUTLET_KEY_PREFIX}${outletId.toLowerCase()}`;

/** Whether a department text is an outlet key (shape only; whether the outlet exists is checked on the server). */
export function isOutletKey(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith(OUTLET_KEY_PREFIX) && UUID.test(value.slice(OUTLET_KEY_PREFIX.length));
}

/** The outlet id inside an outlet key, or null for any other department. */
export function outletIdFromKey(value: string | null | undefined): string | null {
  return isOutletKey(value) ? value.slice(OUTLET_KEY_PREFIX.length).toLowerCase() : null;
}

export const isOutletId = (value: string | null | undefined): value is string => typeof value === "string" && UUID.test(value);

export type OutletLookup = ReadonlyMap<string, OutletInfo> | readonly OutletInfo[] | null | undefined;

function find(lookup: OutletLookup, id: string): OutletInfo | null {
  if (!lookup) return null;
  if (Array.isArray(lookup)) return (lookup as readonly OutletInfo[]).find((o) => o.id === id) ?? null;
  return (lookup as ReadonlyMap<string, OutletInfo>).get(id) ?? null;
}

/** The outlet behind a department text, if it is an outlet key and the lookup knows it. */
export function outletForDepartment(department: string | null | undefined, lookup: OutletLookup): OutletInfo | null {
  const id = outletIdFromKey(department);
  return id ? find(lookup, id) : null;
}

/** The name to show for any department: an outlet's own name, "Point of sale" when it is unknown, else the text itself. */
export function departmentLabel(department: string | null | undefined, lookup?: OutletLookup): string {
  if (!department) return "";
  if (!isOutletKey(department)) return department;
  return outletForDepartment(department, lookup)?.name ?? "Point of sale";
}

export const OUTLET_TEMPLATES: { key: OutletTemplate; label: string; examples: string; description: string }[] = [
  {
    key: "retail",
    label: "Retail store",
    examples: "Book shop, kiosk, gift shop, mini-mart",
    description: "Its own products with barcodes, suppliers, deliveries, stock counts and a scanning till, separate from the hotel store.",
  },
  {
    key: "service",
    label: "Service",
    examples: "Cyber cafe, laundry, salon, gym",
    description: "A price list of services (for example 1 hour browsing, printing per page), a till, and a small stock list for things it uses up.",
  },
  {
    key: "fnb",
    label: "Bar / food",
    examples: "Pool bar, snack bar",
    description: "Runs on the restaurant and bar system: menu, recipes, POS, tips and cash-up.",
  },
];

export const isOutletTemplate = (value: unknown): value is OutletTemplate => value === "retail" || value === "service" || value === "fnb";

export const templateLabel = (template: OutletTemplate) => OUTLET_TEMPLATES.find((t) => t.key === template)?.label ?? template;

/** Pages of an outlet, in menu order, and which templates have them. `built` once its phase is done. */
export const OUTLET_PAGES: { section: string; label: string; templates: OutletTemplate[]; phase: number; built?: boolean }[] = [
  { section: "till", label: "Till", templates: ["retail", "service"], phase: 4, built: true },
  { section: "pos", label: "POS", templates: ["fnb"], phase: 9, built: true },
  { section: "orders", label: "Open orders", templates: ["fnb"], phase: 9, built: true },
  { section: "menu", label: "Menu", templates: ["fnb"], phase: 9, built: true },
  { section: "cash-up", label: "Cash-up", templates: ["fnb"], phase: 9, built: true },
  { section: "products", label: "Products", templates: ["retail", "service"], phase: 2, built: true },
  { section: "stock", label: "Stock", templates: ["retail", "service"], phase: 3, built: true },
  { section: "purchases", label: "Deliveries", templates: ["retail", "service"], phase: 3, built: true },
  { section: "counts", label: "Stock counts", templates: ["retail", "service"], phase: 3, built: true },
  { section: "reorder", label: "Reorder", templates: ["retail", "service"], phase: 7, built: true },
  { section: "shifts", label: "Shifts", templates: ["retail", "service"], phase: 4, built: true },
  { section: "books", label: "Books", templates: ["retail", "service"], phase: 5, built: true },
  { section: "reports", label: "Reports", templates: ["retail", "service", "fnb"], phase: 10, built: true },
  { section: "log", label: "Daily log", templates: ["retail", "service", "fnb"], phase: 10, built: true },
];

export const isOutletPageSection = (value: string) => OUTLET_PAGES.some((p) => p.section === value);

export const outletHomePath = (slug: string, outletId: string) => `/hms/${slug}/outlets/${outletId}`;
