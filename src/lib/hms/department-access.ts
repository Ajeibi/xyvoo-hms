import { OUTLET_PAGES, outletForDepartment, outletHomePath, outletIdFromKey, type OutletInfo, type OutletLookup } from "@/lib/hms/outlet-keys";

export type HmsSectionKey =
  | "dashboard"
  | "reports"
  | "settings"
  | "setup"
  | "rooms"
  | "notifications"
  | "guests"
  | "frontdesk"
  | "reservations"
  | "reservations-settings"
  | "restaurant-bar"
  | "restaurant-bar-settings"
  | "kitchen"
  | "kitchen-settings"
  | "housekeeping"
  | "housekeeping-my-tasks"
  | "housekeeping-assignments"
  | "housekeeping-inspections"
  | "housekeeping-history"
  | "housekeeping-lost-found"
  | "housekeeping-guest-requests"
  | "housekeeping-reports"
  | "housekeeping-settings"
  | "inventory"
  | "inventory-stock"
  | "inventory-receiving"
  | "inventory-requisitions"
  | "inventory-transfers"
  | "inventory-counts"
  | "inventory-waste"
  | "inventory-reports"
  | "inventory-settings"
  | "procurement"
  | "procurement-vendors"
  | "procurement-requisitions"
  | "procurement-orders"
  | "procurement-receiving"
  | "procurement-budgets"
  | "procurement-reports"
  | "procurement-settings"
  | "accounts"
  | "accounts-chart"
  | "accounts-journal"
  | "accounts-trial-balance"
  | "accounts-income-statement"
  | "accounts-balance-sheet"
  | "accounts-cash-flow"
  | "accounts-ledger"
  | "accounts-bank-reconciliation"
  | "accounts-bills"
  | "accounts-ap-aging"
  | "accounts-invoices"
  | "accounts-ar-aging"
  | "accounts-night-audit"
  | "accounts-confirmations"
  | "accounts-reconciliation"
  | "accounts-periods"
  | "accounts-department-pnl"
  | "accounts-exports"
  | "accounts-recurring"
  | "accounts-tax"
  | "accounts-budgets"
  | "accounts-fixed-assets"
  | "accounts-integrations"
  | "accounts-settings"
  | "maintenance"
  | "maintenance-settings"
  | "cashier"
  | "cashier-folios"
  | "cashier-receipts"
  | "cashier-shifts"
  | "cashier-reconciliation"
  | "cashier-reports"
  | "cashier-settings"
  | "hr"
  | "hr-settings"
  | "revenue"
  | "revenue-settings"
  | "team"
  | "activity"
  | "my-work"
  /** Points of sale the hotel creates: the admin list, and an outlet's own pages. The section alone is not
   * enough for an outlet page: it must also check the person holds that outlet (requireOutletAccess). */
  | "outlets"
  | "outlet"
  /** Halls and events. "events" is the full booking desk; "events-money" sees a booking and records its payments;
   * "events-sheet" sees only what to prepare, never a price. */
  | "events"
  | "events-money"
  | "events-sheet"
  | "events-reports"
  | "events-settings";

/**
 * Every Cashier screen is gated by these section keys, never by the role's name, so another department
 * (Reception, later) can be handed the cashier function by adding them to its allowedSections.
 */
export const CASHIER_SECTIONS: HmsSectionKey[] = [
  "cashier",
  "cashier-folios",
  "cashier-receipts",
  "cashier-shifts",
  "cashier-reconciliation",
  "cashier-reports",
  "cashier-settings",
];

/**
 * Who may read the front desk's guest lists (waitlist, incidents, arrivals, guest services): the front desk
 * and reservations. Kitchen, Housekeeping, a point of sale and the rest never get guest names, phones or emails.
 */
export const FRONT_DESK_GUEST_SECTIONS: HmsSectionKey[] = ["frontdesk", "reservations"];

/** The room board shows who is in each room: the front desk, reservations and the admin Rooms screen. */
export const ROOM_BOARD_SECTIONS: HmsSectionKey[] = [...FRONT_DESK_GUEST_SECTIONS, "rooms"];

/** In-house guests are also picked by Accounts when it bills a guest (customer invoices). */
export const IN_HOUSE_GUEST_SECTIONS: HmsSectionKey[] = [...FRONT_DESK_GUEST_SECTIONS, "accounts"];

export type HmsNavIconKey =
  | "dashboard"
  | "frontdesk"
  | "reservations"
  | "rooms"
  | "guests"
  | "accounts"
  | "restaurant-bar"
  | "kitchen"
  | "inventory"
  | "procurement"
  | "housekeeping"
  | "maintenance"
  | "hr"
  | "revenue"
  | "settings"
  | "bell"
  | "moon"
  | "doorOpen"
  | "package"
  | "truck"
  | "arrowLeftRight"
  | "clipboardCheck"
  | "trash2"
  | "store";

export type HmsNavItem = {
  key: string;
  icon: HmsNavIconKey;
  label: string;
  path: string;
  tourTarget?: string;
  /** The department this item sits under in the menu; set only for a person who holds more than one. */
  group?: string;
};

type DepartmentScopeDefinition = {
  departmentRole: string;
  roleLabel: string;
  homeSection: HmsSectionKey;
  settingsSection: HmsSectionKey;
  homePath: (slug: string) => string;
  settingsPath: (slug: string) => string;
  navItems: (slug: string) => HmsNavItem[];
  allowedSections: HmsSectionKey[];
};

const ADMIN_SECTIONS: HmsSectionKey[] = [
  "dashboard",
  "reports",
  "settings",
  "setup",
  "rooms",
  "notifications",
  "guests",
  "frontdesk",
  "reservations",
  "reservations-settings",
  "restaurant-bar",
  "restaurant-bar-settings",
  "kitchen",
  "kitchen-settings",
  "housekeeping",
  "housekeeping-my-tasks",
  "housekeeping-assignments",
  "housekeeping-inspections",
  "housekeeping-history",
  "housekeeping-lost-found",
  "housekeeping-guest-requests",
  "housekeeping-reports",
  "housekeeping-settings",
  "inventory",
  "inventory-stock",
  "inventory-receiving",
  "inventory-requisitions",
  "inventory-transfers",
  "inventory-counts",
  "inventory-waste",
  "inventory-reports",
  "inventory-settings",
  "procurement",
  "procurement-vendors",
  "procurement-requisitions",
  "procurement-orders",
  "procurement-receiving",
  "procurement-budgets",
  "procurement-reports",
  "procurement-settings",
  "accounts",
  "accounts-chart",
  "accounts-journal",
  "accounts-trial-balance",
  "accounts-income-statement",
  "accounts-balance-sheet",
  "accounts-cash-flow",
  "accounts-ledger",
  "accounts-bank-reconciliation",
  "accounts-bills",
  "accounts-ap-aging",
  "accounts-invoices",
  "accounts-ar-aging",
  "accounts-night-audit",
  "accounts-confirmations",
  "accounts-reconciliation",
  "accounts-periods",
  "accounts-fixed-assets",
  "accounts-budgets",
  "accounts-tax",
  "accounts-recurring",
  "accounts-exports",
  "accounts-department-pnl",
  "accounts-integrations",
  "accounts-settings",
  "maintenance",
  "maintenance-settings",
  "cashier",
  "cashier-folios",
  "cashier-receipts",
  "cashier-shifts",
  "cashier-reconciliation",
  "cashier-reports",
  "cashier-settings",
  "hr",
  "hr-settings",
  "revenue",
  "revenue-settings",
  "team",
  "activity",
  "outlets",
  "outlet",
  "events",
  "events-money",
  "events-sheet",
  "events-reports",
  "events-settings",
];

export const DEPARTMENT_ROLE_SCOPES: Record<string, DepartmentScopeDefinition> = {
  "Front Desk": {
    departmentRole: "Front Desk",
    roleLabel: "Front Desk",
    homeSection: "frontdesk",
    settingsSection: "frontdesk",
    homePath: (slug) => `/hms/${slug}/frontdesk`,
    settingsPath: (slug) => `/hms/${slug}/frontdesk`,
    navItems: (slug) => [
      { key: "fd-overview", icon: "dashboard", label: "Overview", path: `/hms/${slug}/frontdesk` },
      {
        key: "fd-arrivals",
        icon: "reservations",
        label: "Arrivals",
        path: `/hms/${slug}/frontdesk/arrivals`,
      },
      {
        key: "fd-reservations",
        icon: "clipboardCheck",
        label: "Reservations",
        path: `/hms/${slug}/reservations`,
      },
      { key: "fd-rooms", icon: "rooms", label: "Rooms", path: `/hms/${slug}/frontdesk/rooms` },
      {
        key: "fd-guest-services",
        icon: "guests",
        label: "Guest services",
        path: `/hms/${slug}/frontdesk/guest-services`,
      },
      { key: "fd-guest-dir", icon: "frontdesk", label: "Guest directory", path: `/hms/${slug}/guests` },
      {
        key: "fd-requests",
        icon: "inventory",
        label: "Requests",
        path: `/hms/${slug}/frontdesk/requests`,
      },
      {
        key: "fd-folio",
        icon: "accounts",
        label: "Folio & billing",
        path: `/hms/${slug}/frontdesk/folio`,
      },
      { key: "fd-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
      { key: "fd-shift", icon: "accounts", label: "My shift", path: `/hms/${slug}/frontdesk/shift` },
      {
        key: "fd-checkout",
        icon: "doorOpen",
        label: "Checkout",
        path: `/hms/${slug}/frontdesk/checkout`,
      },
      { key: "fd-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/reports` },
      {
        key: "fd-notifications",
        icon: "bell",
        label: "Notifications",
        path: `/hms/${slug}/notifications`,
      },
    ],
    allowedSections: ["frontdesk", "reservations", "notifications", "guests", "reports", "events-money", "events-sheet"],
  },
  Housekeeping: {
    departmentRole: "Housekeeping",
    roleLabel: "Housekeeping",
    homeSection: "housekeeping-my-tasks",
    settingsSection: "housekeeping-my-tasks",
    homePath: (slug) => `/hms/${slug}/housekeeping/my-tasks`,
    settingsPath: (slug) => `/hms/${slug}/housekeeping/my-tasks`,
    navItems: (slug) => [
      { key: "housekeeping-my-tasks", icon: "housekeeping", label: "Housekeeping tasks", path: `/hms/${slug}/housekeeping/my-tasks` },
      { key: "housekeeping-history", icon: "clipboardCheck", label: "History", path: `/hms/${slug}/housekeeping/history` },
      { key: "housekeeping-lost-found", icon: "clipboardCheck", label: "Lost & found", path: `/hms/${slug}/housekeeping/lost-found` },
      { key: "housekeeping-guest-requests", icon: "clipboardCheck", label: "Guest requests", path: `/hms/${slug}/housekeeping/guest-requests` },
      { key: "housekeeping-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
      { key: "housekeeping-notifications", icon: "bell", label: "Notifications", path: `/hms/${slug}/notifications` },
    ],
    allowedSections: [
      "housekeeping-my-tasks",
      "housekeeping-history",
      "housekeeping-lost-found",
      "housekeeping-guest-requests",
      "events-sheet",
      "notifications",
    ],
  },
  "Housekeeping Inspector": {
    departmentRole: "Housekeeping Inspector",
    roleLabel: "Housekeeping Inspector",
    homeSection: "housekeeping-inspections",
    settingsSection: "housekeeping-inspections",
    homePath: (slug) => `/hms/${slug}/housekeeping/inspections`,
    settingsPath: (slug) => `/hms/${slug}/housekeeping/inspections`,
    navItems: (slug) => [
      { key: "housekeeping-inspections", icon: "clipboardCheck", label: "Inspections", path: `/hms/${slug}/housekeeping/inspections` },
      { key: "inspection-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
      { key: "housekeeping-history", icon: "clipboardCheck", label: "History", path: `/hms/${slug}/housekeeping/history` },
      { key: "housekeeping-lost-found", icon: "clipboardCheck", label: "Lost & found", path: `/hms/${slug}/housekeeping/lost-found` },
      { key: "housekeeping-notifications", icon: "bell", label: "Notifications", path: `/hms/${slug}/notifications` },
    ],
    allowedSections: [
      "housekeeping-inspections",
      "housekeeping-history",
      "housekeeping-lost-found",
      "events-sheet",
      "notifications",
    ],
  },
  "F&B Staff": {
    departmentRole: "F&B Staff",
    roleLabel: "Food & Beverage",
    homeSection: "restaurant-bar",
    settingsSection: "restaurant-bar-settings",
    homePath: (slug) => `/hms/${slug}/restaurant-bar`,
    settingsPath: (slug) => `/hms/${slug}/restaurant-bar`,
    navItems: (slug) => [
      { key: "fb-orders", icon: "reservations", label: "Orders", path: `/hms/${slug}/restaurant-bar/orders` },
      { key: "fb-pos", icon: "dashboard", label: "POS", path: `/hms/${slug}/restaurant-bar` },
      { key: "fb-tables", icon: "rooms", label: "Tables", path: `/hms/${slug}/restaurant-bar/tables` },
      {
        key: "fb-history",
        icon: "reservations",
        label: "Order history",
        path: `/hms/${slug}/restaurant-bar/history`,
      },
      {
        key: "fb-guest-requests",
        icon: "clipboardCheck",
        label: "Guest requests",
        path: `/hms/${slug}/restaurant-bar/guest-requests`,
      },
      { key: "fb-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
    ],
    allowedSections: ["restaurant-bar", "events-sheet", "notifications"],
  },
  Kitchen: {
    departmentRole: "Kitchen",
    roleLabel: "Kitchen",
    homeSection: "kitchen",
    settingsSection: "kitchen-settings",
    homePath: (slug) => `/hms/${slug}/kitchen`,
    settingsPath: (slug) => `/hms/${slug}/kitchen`,
    navItems: (slug) => [
      { key: "kitchen-live", icon: "dashboard", label: "Live orders", path: `/hms/${slug}/kitchen` },
      { key: "kitchen-menu", icon: "inventory", label: "Menu", path: `/hms/${slug}/kitchen/menu` },
      { key: "kitchen-history", icon: "reservations", label: "Order history", path: `/hms/${slug}/kitchen/history` },
      { key: "kitchen-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
    ],
    allowedSections: ["kitchen", "events-sheet", "notifications"],
  },
  Maintenance: {
    departmentRole: "Maintenance",
    roleLabel: "Maintenance",
    homeSection: "maintenance",
    settingsSection: "maintenance-settings",
    homePath: (slug) => `/hms/${slug}/maintenance`,
    settingsPath: (slug) => `/hms/${slug}/maintenance/settings`,
    navItems: (slug) => [
      { key: "maintenance-dashboard", icon: "dashboard", label: "Dashboard", path: `/hms/${slug}/maintenance` },
      { key: "maintenance-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
      { key: "maintenance-settings", icon: "settings", label: "Settings", path: `/hms/${slug}/maintenance/settings` },
    ],
    allowedSections: ["maintenance", "maintenance-settings", "events-sheet", "notifications"],
  },
  Procurement: {
    departmentRole: "Procurement",
    roleLabel: "Procurement",
    homeSection: "procurement",
    settingsSection: "procurement-settings",
    homePath: (slug) => `/hms/${slug}/procurement`,
    settingsPath: (slug) => `/hms/${slug}/procurement/settings`,
    navItems: (slug) => [
      { key: "procurement-dashboard", icon: "dashboard", label: "Dashboard", path: `/hms/${slug}/procurement` },
      { key: "procurement-requisitions", icon: "reservations", label: "Requisitions", path: `/hms/${slug}/procurement/requisitions` },
      { key: "procurement-vendors", icon: "truck", label: "Vendors", path: `/hms/${slug}/procurement/vendors` },
      { key: "procurement-orders", icon: "package", label: "Purchase orders", path: `/hms/${slug}/procurement/orders` },
      { key: "procurement-receiving", icon: "clipboardCheck", label: "Receiving", path: `/hms/${slug}/procurement/receiving` },
      { key: "procurement-budgets", icon: "revenue", label: "Budgets", path: `/hms/${slug}/procurement/budgets` },
      { key: "procurement-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/procurement/reports` },
      {
        key: "procurement-notifications",
        icon: "bell",
        label: "Notifications",
        path: `/hms/${slug}/notifications`,
      },
      { key: "procurement-settings", icon: "settings", label: "Settings", path: `/hms/${slug}/procurement/settings` },
    ],
    allowedSections: [
      "procurement",
      "procurement-vendors",
      "procurement-requisitions",
      "procurement-orders",
      "procurement-receiving",
      "procurement-budgets",
      "procurement-reports",
      "procurement-settings",
      "notifications",
    ],
  },
  "Store / Inventory": {
    departmentRole: "Store / Inventory",
    roleLabel: "Inventory",
    homeSection: "inventory",
    settingsSection: "inventory-settings",
    homePath: (slug) => `/hms/${slug}/inventory`,
    settingsPath: (slug) => `/hms/${slug}/inventory/settings`,
    navItems: (slug) => [
      { key: "inventory-dashboard", icon: "dashboard", label: "Dashboard", path: `/hms/${slug}/inventory` },
      { key: "inventory-stock", icon: "package", label: "Stock levels", path: `/hms/${slug}/inventory/stock` },
      { key: "inventory-receiving", icon: "truck", label: "Receiving", path: `/hms/${slug}/inventory/receiving` },
      {
        key: "inventory-requisitions",
        icon: "reservations",
        label: "Requisitions",
        path: `/hms/${slug}/inventory/requisitions`,
      },
      {
        key: "inventory-transfers",
        icon: "arrowLeftRight",
        label: "Transfers",
        path: `/hms/${slug}/inventory/transfers`,
      },
      { key: "inventory-counts", icon: "clipboardCheck", label: "Stock counts", path: `/hms/${slug}/inventory/counts` },
      { key: "inventory-waste", icon: "trash2", label: "Waste & spoilage", path: `/hms/${slug}/inventory/waste` },
      { key: "inventory-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/inventory/reports` },
      { key: "inventory-events", icon: "reservations", label: "Events", path: `/hms/${slug}/events/work` },
    ],
    allowedSections: [
      "inventory",
      "inventory-stock",
      "inventory-receiving",
      "inventory-requisitions",
      "inventory-transfers",
      "inventory-counts",
      "inventory-waste",
      "inventory-reports",
      "events-sheet",
      "notifications",
    ],
  },
  Accounts: {
    departmentRole: "Accounts",
    roleLabel: "Accounts",
    homeSection: "accounts",
    settingsSection: "accounts-settings",
    homePath: (slug) => `/hms/${slug}/accounts`,
    settingsPath: (slug) => `/hms/${slug}/accounts/settings`,
    navItems: (slug) => [
      { key: "accounts-dashboard", icon: "dashboard", label: "Dashboard", path: `/hms/${slug}/accounts` },
      { key: "accounts-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/reports` },
      { key: "accounts-chart", icon: "clipboardCheck", label: "Chart of accounts", path: `/hms/${slug}/accounts/chart` },
      { key: "accounts-journal", icon: "clipboardCheck", label: "Journal entries", path: `/hms/${slug}/accounts/journal` },
      { key: "accounts-trial-balance", icon: "clipboardCheck", label: "Trial balance", path: `/hms/${slug}/accounts/trial-balance` },
      { key: "accounts-income-statement", icon: "clipboardCheck", label: "Income statement", path: `/hms/${slug}/accounts/income-statement` },
      { key: "accounts-balance-sheet", icon: "clipboardCheck", label: "Balance sheet", path: `/hms/${slug}/accounts/balance-sheet` },
      { key: "accounts-cash-flow", icon: "clipboardCheck", label: "Cash flow", path: `/hms/${slug}/accounts/cash-flow` },
      { key: "accounts-bank-reconciliation", icon: "clipboardCheck", label: "Bank reconciliation", path: `/hms/${slug}/accounts/bank-reconciliation` },
      { key: "accounts-bills", icon: "clipboardCheck", label: "Vendor bills", path: `/hms/${slug}/accounts/bills` },
      { key: "accounts-ap-aging", icon: "clipboardCheck", label: "AP aging", path: `/hms/${slug}/accounts/ap-aging` },
      { key: "accounts-invoices", icon: "clipboardCheck", label: "Customer invoices", path: `/hms/${slug}/accounts/invoices` },
      { key: "accounts-ar-aging", icon: "clipboardCheck", label: "AR aging", path: `/hms/${slug}/accounts/ar-aging` },
      { key: "accounts-night-audit", icon: "clipboardCheck", label: "Night audit", path: `/hms/${slug}/accounts/night-audit` },
      { key: "accounts-confirmations", icon: "clipboardCheck", label: "Awaiting confirmation", path: `/hms/${slug}/accounts/confirmations` },
      { key: "accounts-reconciliation", icon: "clipboardCheck", label: "Payment reconciliation", path: `/hms/${slug}/accounts/reconciliation` },
      { key: "accounts-periods", icon: "clipboardCheck", label: "Period close", path: `/hms/${slug}/accounts/periods` },
      { key: "accounts-fixed-assets", icon: "clipboardCheck", label: "Fixed assets", path: `/hms/${slug}/accounts/fixed-assets` },
      { key: "accounts-budgets", icon: "clipboardCheck", label: "Budgets", path: `/hms/${slug}/accounts/budgets` },
      { key: "accounts-tax", icon: "clipboardCheck", label: "Tax reports", path: `/hms/${slug}/accounts/tax` },
      { key: "accounts-recurring", icon: "clipboardCheck", label: "Recurring", path: `/hms/${slug}/accounts/recurring` },
      { key: "accounts-exports", icon: "clipboardCheck", label: "Exports", path: `/hms/${slug}/accounts/exports` },
      { key: "accounts-department-pnl", icon: "clipboardCheck", label: "Department P&L", path: `/hms/${slug}/accounts/department-pnl` },
      { key: "accounts-integrations", icon: "clipboardCheck", label: "Integrations", path: `/hms/${slug}/accounts/integrations` },
      { key: "accounts-events", icon: "reservations", label: "Halls & events", path: `/hms/${slug}/events/work` },
      { key: "accounts-cashups", icon: "clipboardCheck", label: "Cashier cash-ups", path: `/hms/${slug}/cashier/reconciliation` },
      { key: "accounts-settings", icon: "settings", label: "Settings", path: `/hms/${slug}/accounts/settings` },
    ],
    allowedSections: [
      "accounts",
      "accounts-chart",
      "accounts-journal",
      "accounts-trial-balance",
      "accounts-income-statement",
      "accounts-balance-sheet",
      "accounts-cash-flow",
      "accounts-ledger",
      "accounts-bank-reconciliation",
      "accounts-bills",
      "accounts-ap-aging",
      "accounts-invoices",
      "accounts-ar-aging",
      "accounts-night-audit",
      "accounts-confirmations",
      "accounts-reconciliation",
      "accounts-periods",
      "accounts-fixed-assets",
      "accounts-budgets",
      "accounts-tax",
      "accounts-recurring",
      "accounts-exports",
      "accounts-department-pnl",
      "accounts-integrations",
      "accounts-settings",
      // Accounts accepts the cashiers' daily cash-ups; nothing else of the Cashier.
      "cashier-reconciliation",
      "events-money",
      "events-sheet",
      "events-reports",
      "reports",
      "notifications",
    ],
  },
  Cashier: {
    departmentRole: "Cashier",
    roleLabel: "Cashier",
    homeSection: "cashier",
    settingsSection: "cashier-settings",
    homePath: (slug) => `/hms/${slug}/cashier`,
    settingsPath: (slug) => `/hms/${slug}/cashier/settings`,
    navItems: (slug) => [
      { key: "cashier-home", icon: "dashboard", label: "Overview", path: `/hms/${slug}/cashier` },
      { key: "cashier-folios", icon: "accounts", label: "Settle folios", path: `/hms/${slug}/cashier/folios` },
      { key: "cashier-receipts", icon: "clipboardCheck", label: "Receipts", path: `/hms/${slug}/cashier/receipts` },
      { key: "cashier-events", icon: "reservations", label: "Event payments", path: `/hms/${slug}/events/work` },
      { key: "cashier-shifts", icon: "arrowLeftRight", label: "Shifts & cash-up", path: `/hms/${slug}/cashier/shifts` },
      { key: "cashier-reconciliation", icon: "clipboardCheck", label: "Reconciliation", path: `/hms/${slug}/cashier/reconciliation` },
      { key: "cashier-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/cashier/reports` },
      { key: "cashier-notifications", icon: "bell", label: "Notifications", path: `/hms/${slug}/notifications` },
      { key: "cashier-settings", icon: "settings", label: "Settings", path: `/hms/${slug}/cashier/settings` },
    ],
    allowedSections: [...CASHIER_SECTIONS, "events-money", "events-sheet", "notifications"],
  },
  "HR Manager": {
    departmentRole: "HR Manager",
    roleLabel: "HR",
    homeSection: "hr",
    settingsSection: "hr-settings",
    homePath: (slug) => `/hms/${slug}/hr`,
    settingsPath: (slug) => `/hms/${slug}/hr/settings`,
    navItems: (slug) => [
      { key: "hr-dashboard", icon: "dashboard", label: "Dashboard", path: `/hms/${slug}/hr` },
      { key: "hr-settings", icon: "settings", label: "Settings", path: `/hms/${slug}/hr/settings` },
    ],
    allowedSections: ["hr", "hr-settings", "notifications"],
  },
  Events: {
    departmentRole: "Events",
    roleLabel: "Events",
    homeSection: "events",
    settingsSection: "events-settings",
    homePath: (slug) => `/hms/${slug}/events`,
    settingsPath: (slug) => `/hms/${slug}/events/setup`,
    navItems: (slug) => eventsNavItems(slug),
    allowedSections: ["events", "events-money", "events-sheet", "events-reports", "events-settings", "notifications"],
  },
};

/** The Events menu. The admin gets the same pages as tabs inside the Events screens. */
export function eventsNavItems(slug: string): HmsNavItem[] {
  return [
    { key: "events-calendar", icon: "reservations", label: "Bookings", path: `/hms/${slug}/events` },
    { key: "events-work", icon: "clipboardCheck", label: "Event sheets", path: `/hms/${slug}/events/work` },
    { key: "events-shift", icon: "accounts", label: "My shift", path: `/hms/${slug}/events/shift` },
    { key: "events-reports", icon: "revenue", label: "Reports", path: `/hms/${slug}/events/reports` },
    { key: "events-notifications", icon: "bell", label: "Notifications", path: `/hms/${slug}/notifications` },
    { key: "events-setup", icon: "settings", label: "Halls and prices", path: `/hms/${slug}/events/setup` },
  ];
}

/**
 * The admin / GM menu. Each point of sale the hotel created shows as a department of its own, by name, in place of
 * the one "Points of sale" entry; with none yet, that entry stays so the admin can find where to set one up.
 */
export function getAdminNavItems(slug: string, outlets: readonly OutletInfo[] = []): HmsNavItem[] {
  const items = adminNavItems(slug);
  if (outlets.length === 0) return items;
  return items.flatMap((item) =>
    item.key === "outlets"
      ? outlets.map((o) => ({ key: `outlet-${o.id}`, icon: "store" as const, label: o.name, path: outletHomePath(slug, o.id) }))
      : [item],
  );
}

function adminNavItems(slug: string): HmsNavItem[] {
  return [
    {
      key: "dashboard",
      icon: "dashboard",
      label: "Dashboard",
      path: `/hms/${slug}/dashboard`,
      tourTarget: "sidebar-dashboard",
    },
    {
      key: "approvals",
      icon: "clipboardCheck",
      label: "Approvals",
      path: `/hms/${slug}/approvals`,
    },
    {
      key: "reports",
      icon: "revenue",
      label: "Reports",
      path: `/hms/${slug}/reports`,
    },
    {
      key: "frontdesk",
      icon: "frontdesk",
      label: "Front Desk",
      path: `/hms/${slug}/frontdesk`,
      tourTarget: "sidebar-frontdesk",
    },
    {
      key: "reservations",
      icon: "reservations",
      label: "Reservations",
      path: `/hms/${slug}/reservations`,
      tourTarget: "sidebar-reservations",
    },
    {
      key: "rooms",
      icon: "rooms",
      label: "Rooms",
      path: `/hms/${slug}/rooms`,
      tourTarget: "sidebar-rooms",
    },
    {
      key: "guests",
      icon: "guests",
      label: "Guests",
      path: `/hms/${slug}/guests`,
      tourTarget: "sidebar-guests",
    },
    {
      key: "accounts",
      icon: "accounts",
      label: "Accounts",
      path: `/hms/${slug}/accounts`,
      tourTarget: "sidebar-accounts",
    },
    {
      key: "cashier",
      icon: "accounts",
      label: "Cashier",
      path: `/hms/${slug}/cashier`,
    },
    {
      key: "restaurant-bar",
      icon: "restaurant-bar",
      label: "Food & Beverage",
      path: `/hms/${slug}/restaurant-bar`,
      tourTarget: "sidebar-restaurant-bar",
    },
    {
      key: "kitchen",
      icon: "kitchen",
      label: "Kitchen",
      path: `/hms/${slug}/kitchen`,
    },
    {
      key: "inventory",
      icon: "inventory",
      label: "Inventory",
      path: `/hms/${slug}/inventory`,
      tourTarget: "sidebar-inventory",
    },
    {
      key: "procurement",
      icon: "procurement",
      label: "Procurement",
      path: `/hms/${slug}/procurement`,
    },
    {
      key: "housekeeping",
      icon: "housekeeping",
      label: "Housekeeping",
      path: `/hms/${slug}/housekeeping`,
      tourTarget: "sidebar-housekeeping",
    },
    {
      key: "maintenance",
      icon: "maintenance",
      label: "Maintenance",
      path: `/hms/${slug}/maintenance`,
    },
    {
      key: "hr",
      icon: "hr",
      label: "HR",
      path: `/hms/${slug}/hr`,
    },
    {
      key: "revenue",
      icon: "revenue",
      label: "Revenue",
      path: `/hms/${slug}/revenue`,
    },
    {
      key: "events",
      icon: "reservations",
      label: "Halls & Events",
      path: `/hms/${slug}/events`,
    },
    {
      key: "outlets",
      icon: "store",
      label: "Points of sale",
      path: `/hms/${slug}/outlets`,
    },
    {
      key: "shifts",
      icon: "hr",
      label: "Shifts",
      path: `/hms/${slug}/shifts`,
    },
    {
      key: "activity",
      icon: "clipboardCheck",
      label: "Activity",
      path: `/hms/${slug}/activity`,
    },
    {
      key: "settings",
      icon: "settings",
      label: "Settings",
      path: `/hms/${slug}/settings`,
      tourTarget: "sidebar-settings",
    },
  ];
}

/** The granular Front Desk sub-nav (Arrivals, Rooms, Folio, etc.) — Admin/Owner only see the
 * single "Front Desk" tile in their own sidebar, so this powers a secondary panel that lets
 * them jump directly into any Front Desk page without switching role. */
export function getFrontDeskNavItems(slug: string): HmsNavItem[] {
  return DEPARTMENT_ROLE_SCOPES["Front Desk"].navItems(slug);
}

export function isAdminLikeRole(role: string | null) {
  return role === "owner" || role === "admin";
}

export function hasFullHotelAccess(
  membershipRole: string | null,
  departmentRole: string | null,
) {
  return (
    membershipRole === "owner" ||
    (membershipRole === "admin" &&
      (!departmentRole || departmentRole === "Admin / GM" || departmentRole === "Owner"))
  );
}

/**
 * The generic scope of a point of sale the hotel created (department text `outlet:<id>`). Paths come from the id
 * alone, so this stays pure; with the outlet's row (`info`) the label is its name and the menu shows only the
 * pages its template has. Without it (pure callers such as the merge screen) the label is "Point of sale".
 */
function outletScopeDefinition(departmentRole: string, outletId: string, info: OutletInfo | null): DepartmentScopeDefinition {
  const home = (slug: string) => outletHomePath(slug, outletId);
  const pages = OUTLET_PAGES.filter((p) => !info || p.templates.includes(info.template));
  return {
    departmentRole,
    roleLabel: info?.name ?? "Point of sale",
    homeSection: "outlet",
    settingsSection: "outlet",
    homePath: home,
    settingsPath: home,
    navItems: (slug) => [
      { key: `outlet-${outletId}`, icon: "store", label: "Overview", path: home(slug) },
      ...pages.map((p) => ({ key: `outlet-${outletId}-${p.section}`, icon: "store" as const, label: p.label, path: `${home(slug)}/${p.section}` })),
    ],
    allowedSections: ["outlet", "notifications"],
  };
}

export function getDepartmentScopeDefinition(departmentRole: string | null, outlets?: OutletLookup) {
  if (!departmentRole) return null;
  const outletId = outletIdFromKey(departmentRole);
  if (outletId) return outletScopeDefinition(departmentRole, outletId, outletForDepartment(departmentRole, outlets));
  return DEPARTMENT_ROLE_SCOPES[departmentRole] ?? null;
}

export function getAdminAllowedSections() {
  return ADMIN_SECTIONS;
}
