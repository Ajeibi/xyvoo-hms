import { DEPARTMENT_ROLE_SCOPES } from "@/lib/hms/department-access";
import { isOutletKey } from "@/lib/hms/outlet-keys";

/**
 * The installable HMS department apps: the single source of truth for their
 * names, colours, icons, entry points and which logins belong to which app.
 * Manifests, the Apps page, the install page and the icon script all read this.
 */
export const HMS_APP_IDS = [
  "reception",
  "housekeeping",
  "events",
  "restaurant",
  "kitchen",
  "maintenance",
  "stores",
  "purchasing",
  "accounts",
  "cashier",
  "hr",
  "outlet",
  "manager",
] as const;

export type HmsAppId = (typeof HMS_APP_IDS)[number];

export type HmsAppShortcut = {
  name: string;
  shortName: string;
  description?: string;
  /** Path under the hotel, e.g. "/frontdesk/arrivals". */
  path: string;
};

export type HmsApp = {
  id: HmsAppId;
  /** Installed name, e.g. "XYVOO RECEPTION". The hotel name never goes in it. */
  name: string;
  /** Label under the icon. Android truncates near 12 characters. */
  shortName: string;
  description: string;
  /** Title bar colour and icon background. The white shield reads on it (4.5:1 or better). */
  themeColor: string;
  /** Splash screen colour: a pale tint of the theme colour. */
  backgroundColor: string;
  orientation: "portrait" | "any";
  /**
   * `department_role` values (see DEPARTMENT_ROLE_SCOPES) whose logins this app is for. The Outlet app has none:
   * points of sale are made by each hotel, so every `outlet:<id>` key maps to it (appForDepartmentRole).
   */
  departmentRoles: readonly string[];
  /** True for the app admins and owners use: it is not tied to a department login. */
  adminApp?: boolean;
  /** Where the app opens, from the department's own homePath. */
  homePath: (slug: string) => string;
  shortcuts: readonly HmsAppShortcut[];
  /** Manifest `categories`. */
  categories: readonly string[];
};

type AppDefinition = Omit<HmsApp, "homePath"> & { homePath?: (slug: string) => string };

/** Reuses the department's homePath so apps and departments cannot drift apart. */
function homeFromRole(role: string): (slug: string) => string {
  return (slug) => DEPARTMENT_ROLE_SCOPES[role].homePath(slug);
}

const DEFINITIONS: readonly AppDefinition[] = [
  {
    id: "reception",
    name: "XYVOO RECEPTION",
    shortName: "Reception",
    description: "Front desk: arrivals, check-in, guests and the room board.",
    themeColor: "#1565D8",
    backgroundColor: "#EAF1FD",
    orientation: "any",
    departmentRoles: ["Front Desk"],
    shortcuts: [
      { name: "New booking", shortName: "Booking", path: "/reservations" },
      { name: "Today's arrivals", shortName: "Arrivals", path: "/frontdesk/arrivals" },
      { name: "Check-out", shortName: "Check-out", path: "/frontdesk/checkout" },
    ],
    categories: ["business", "productivity"],
  },
  {
    id: "housekeeping",
    name: "XYVOO HOUSEKEEPING",
    shortName: "Housekeeping",
    description: "Housekeeping tasks, room status, inspections and lost and found.",
    themeColor: "#0E7490",
    backgroundColor: "#E6F4F7",
    orientation: "portrait",
    departmentRoles: ["Housekeeping", "Housekeeping Inspector"],
    shortcuts: [
      { name: "My tasks", shortName: "My tasks", path: "/housekeeping/my-tasks" },
      { name: "Guest requests", shortName: "Requests", path: "/housekeeping/guest-requests" },
    ],
    categories: ["business", "productivity"],
  },
  {
    id: "events",
    name: "XYVOO EVENTS",
    shortName: "Events",
    description: "Halls and events: bookings, quotes, payments and event sheets.",
    themeColor: "#7E22CE",
    backgroundColor: "#F5ECFC",
    orientation: "any",
    departmentRoles: ["Events"],
    shortcuts: [
      { name: "New event", shortName: "New event", path: "/events/new" },
      { name: "Event sheets", shortName: "Sheets", path: "/events/work" },
    ],
    categories: ["business", "productivity"],
  },
  {
    id: "restaurant",
    name: "XYVOO RESTAURANT",
    shortName: "Restaurant",
    description: "Restaurant and bar point of sale: tables, orders and order history.",
    themeColor: "#C2410C",
    backgroundColor: "#FBEDE5",
    orientation: "any",
    departmentRoles: ["F&B Staff"],
    shortcuts: [
      { name: "New order", shortName: "New order", path: "/restaurant-bar" },
      { name: "Tables", shortName: "Tables", path: "/restaurant-bar/tables" },
    ],
    categories: ["business", "food"],
  },
  {
    id: "kitchen",
    name: "XYVOO KITCHEN",
    shortName: "Kitchen",
    description: "Kitchen display: live tickets and order status.",
    themeColor: "#B91C1C",
    backgroundColor: "#FAE8E8",
    orientation: "any",
    departmentRoles: ["Kitchen"],
    shortcuts: [{ name: "Live orders", shortName: "Live", path: "/kitchen" }],
    categories: ["business", "food"],
  },
  {
    id: "maintenance",
    name: "XYVOO MAINTENANCE",
    shortName: "Maintenance",
    description: "Maintenance work orders, faults and assets.",
    themeColor: "#B45309",
    backgroundColor: "#FBF0E1",
    orientation: "portrait",
    departmentRoles: ["Maintenance"],
    shortcuts: [{ name: "Work orders", shortName: "Work orders", path: "/maintenance" }],
    categories: ["business", "productivity"],
  },
  {
    id: "stores",
    name: "XYVOO STORES",
    shortName: "Stores",
    description: "Store and inventory: stock levels, receiving, counts and waste.",
    themeColor: "#4338CA",
    backgroundColor: "#ECEBFA",
    orientation: "any",
    departmentRoles: ["Store / Inventory"],
    shortcuts: [
      { name: "Stock levels", shortName: "Stock", path: "/inventory/stock" },
      { name: "Stock counts", shortName: "Counts", path: "/inventory/counts" },
      { name: "Waste and spoilage", shortName: "Waste", path: "/inventory/waste" },
    ],
    categories: ["business", "productivity"],
  },
  {
    id: "purchasing",
    name: "XYVOO PURCHASING",
    shortName: "Purchasing",
    description: "Procurement: requisitions, vendors and purchase orders.",
    themeColor: "#7E22CE",
    backgroundColor: "#F2E8FB",
    orientation: "any",
    departmentRoles: ["Procurement"],
    shortcuts: [
      { name: "Requisitions", shortName: "Requisitions", path: "/procurement/requisitions" },
      { name: "Purchase orders", shortName: "Orders", path: "/procurement/orders" },
    ],
    categories: ["business", "finance"],
  },
  {
    id: "accounts",
    name: "XYVOO ACCOUNTS",
    shortName: "Accounts",
    description: "Accounts: journals, bills, invoices, reports and period close.",
    themeColor: "#15803D",
    backgroundColor: "#E6F3EB",
    orientation: "any",
    departmentRoles: ["Accounts"],
    shortcuts: [
      { name: "Journal entries", shortName: "Journal", path: "/accounts/journal" },
      { name: "Reports", shortName: "Reports", path: "/reports" },
    ],
    categories: ["business", "finance"],
  },
  {
    id: "cashier",
    name: "XYVOO CASHIER",
    shortName: "Cashier",
    description: "Cashier: settle folios, record payments, print receipts, count cash and close shifts.",
    themeColor: "#0F766E",
    backgroundColor: "#E4F3F1",
    orientation: "any",
    departmentRoles: ["Cashier"],
    shortcuts: [
      { name: "Settle folios", shortName: "Folios", path: "/cashier/folios" },
      { name: "Shift and cash-up", shortName: "Shift", path: "/cashier/shifts" },
    ],
    categories: ["business", "finance"],
  },
  {
    id: "hr",
    name: "XYVOO HR",
    shortName: "HR",
    description: "Human resources: staff records, attendance and leave.",
    themeColor: "#BE185D",
    backgroundColor: "#FAE7F0",
    orientation: "any",
    departmentRoles: ["HR Manager"],
    shortcuts: [],
    categories: ["business", "productivity"],
  },
  {
    // One app for every point of sale the hotel creates (outlets plan, Phase 11). The manifest is the same for
    // everyone, so it opens on the Points of sale page, which sends an outlet login straight to its own outlet
    // (admins and owners see the list). The till needs a connection: money is never taken offline.
    id: "outlet",
    name: "XYVOO OUTLET",
    shortName: "Outlet",
    description: "A point of sale the hotel runs: book shop, kiosk, cyber cafe or pool bar. Till, stock, reports and daily log.",
    themeColor: "#4D7C0F",
    backgroundColor: "#EEF4E6",
    orientation: "any",
    departmentRoles: [],
    homePath: (slug) => `/hms/${slug}/outlets`,
    shortcuts: [],
    categories: ["business", "shopping"],
  },
  {
    id: "manager",
    name: "XYVOO MANAGER",
    shortName: "Manager",
    description: "The whole hotel for the owner and general manager: dashboard, reports and settings.",
    themeColor: "#1E293B",
    backgroundColor: "#E9ECF0",
    orientation: "any",
    departmentRoles: ["Admin / GM", "Owner"],
    adminApp: true,
    homePath: (slug) => `/hms/${slug}/dashboard`,
    shortcuts: [
      { name: "Reports", shortName: "Reports", path: "/reports" },
      { name: "Activity", shortName: "Activity", path: "/activity" },
    ],
    categories: ["business", "productivity"],
  },
];

export const HMS_APPS: readonly HmsApp[] = DEFINITIONS.map((d) => ({
  ...d,
  homePath: d.homePath ?? homeFromRole(d.departmentRoles[0]),
}));

const BY_ID = new Map<string, HmsApp>(HMS_APPS.map((a) => [a.id, a]));

export function getHmsApp(id: string): HmsApp | null {
  return BY_ID.get(id) ?? null;
}

export function isHmsAppId(id: string): id is HmsAppId {
  return BY_ID.has(id);
}

/** The app for a login's department role; admins and owners (no department role) get the Manager app, points of sale the Outlet app. */
export function appForDepartmentRole(departmentRole: string | null): HmsApp | null {
  if (!departmentRole) return BY_ID.get("manager") ?? null;
  if (isOutletKey(departmentRole)) return BY_ID.get("outlet") ?? null;
  return HMS_APPS.find((a) => a.departmentRoles.includes(departmentRole)) ?? null;
}

/** Every app a login may open: the app of each department it holds (its own, then any its own absorbs). */
export function appsForDepartmentRoles(departmentRoles: readonly string[]): HmsApp[] {
  const out: HmsApp[] = [];
  for (const role of departmentRoles) {
    const app = appForDepartmentRole(role);
    if (app && !out.includes(app)) out.push(app);
  }
  return out;
}

/** Whether the app belongs to one of the departments a login holds. Someone with no department may open none (admins are handled by the caller). */
export function appAllowedForDepartments(appId: string, departmentRoles: readonly string[]): boolean {
  return appsForDepartmentRoles(departmentRoles).some((a) => a.id === appId);
}

/** A shortcut's full path for a hotel. */
export function shortcutPath(slug: string, shortcut: HmsAppShortcut) {
  return `/hms/${slug}${shortcut.path}`;
}
