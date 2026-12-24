import { isOutletKey } from "@/lib/hms/outlet-keys";

/**
 * Every alert type the HMS raises, grouped so each person can choose what they get
 * ("My alerts" works per group, not per type). A type not listed here falls into "other".
 */
export const ALERT_GROUPS = [
  { key: "approvals", label: "Approvals and reports", hint: "For the general manager: spending to approve, refunds, cancelled charges and department reports" },
  { key: "front_desk", label: "Front desk", hint: "Arrivals, check-outs, bookings and room moves" },
  { key: "housekeeping", label: "Housekeeping and rooms", hint: "Room status, cleans, tasks given to you, inspections and room blocks" },
  { key: "kitchen", label: "Kitchen tickets", hint: "New orders sent to the kitchen" },
  { key: "maintenance", label: "Maintenance work orders", hint: "New and urgent faults and overdue work orders" },
  { key: "guest_services", label: "Guest services", hint: "Guest requests, complaints and incidents" },
  { key: "money", label: "Money", hint: "Payments, balances due, refunds and cash float" },
  { key: "stock", label: "Stock", hint: "Items at or below their reorder point" },
  { key: "purchasing", label: "Purchasing", hint: "Purchase orders, deliveries, budgets and supplier bills" },
  { key: "outlets", label: "Points of sale", hint: "Low stock, shifts, counts and voids at a shop, cyber cafe or pool bar" },
  { key: "events", label: "Halls and events", hint: "Event bookings, holds running out, changes to an event sheet and event payments due" },
  { key: "assigned", label: "Assigned to me", hint: "Work orders given to you: when you're assigned one, when it turns urgent and when it goes overdue" },
  { key: "other", label: "Everything else", hint: "Alerts that don't fit another group" },
] as const;

export type AlertGroup = (typeof ALERT_GROUPS)[number]["key"];

/*
 * "assigned" holds no alert types: an alert is filed under its own group (a work order under "maintenance").
 * It is the choice used for the person an alert is addressed to (`sendAlert`'s `toUserId`), so a technician
 * can have their own jobs buzz their phone without hearing about every other fault.
 */

const TYPE_GROUP: Record<string, AlertGroup> = {
  walk_in_check_in: "front_desk",
  reservation_created: "front_desk",
  reservation_cancelled: "front_desk",
  vip_arrival: "front_desk",
  arrival_room_not_ready: "front_desk",
  arrival_outstanding_payment: "front_desk",
  checkout_completed: "front_desk",
  overdue_checkout: "front_desk",
  no_show: "front_desk",
  stay_dates_changed: "front_desk",
  waitlist_match: "front_desk",
  room_moved: "front_desk",
  key_reissued: "front_desk",
  room_unlock: "front_desk",
  connecting_linked: "front_desk",
  connecting_unlinked: "front_desk",
  room_order_locked: "front_desk",

  room_status: "housekeeping",
  room_ready: "housekeeping",
  room_blocked: "housekeeping",
  room_incident: "housekeeping",
  maintenance: "housekeeping",
  priority_clean: "housekeeping",
  housekeeping_priority_overdue: "housekeeping",
  housekeeping_inspection_failed: "housekeeping",
  housekeeping_task_assigned: "housekeeping",

  kitchen_ticket_new: "kitchen",

  event_confirmed: "events",
  event_sheet_changed: "events",
  event_cancelled: "events",
  event_hold_expiring: "events",
  event_hold_released: "events",
  event_date_free: "events",
  event_payment_due: "events",
  event_payment_late: "events",
  event_final_numbers: "events",
  event_task_due: "events",
  event_follow_up: "events",
  event_enquiry: "events",
  event_quote_accepted: "events",
  event_feedback: "events",

  work_order_new: "maintenance",
  work_order_urgent: "maintenance",
  work_order_overdue: "maintenance",
  work_order_assigned: "maintenance",

  guest_incident_logged: "guest_services",
  guest_incident_escalated: "guest_services",
  guest_request_sla_breach: "guest_services",
  guest_service_request: "guest_services",
  guest_service_escalated: "guest_services",
  guest_service_completed: "guest_services",
  guest_service_assigned: "guest_services",

  payment_received: "money",
  folio_balance_due: "money",
  refund_pending: "money",
  large_charge_posted: "money",
  cash_float_variance: "money",
  commission_due: "money",
  customer_invoice_payment_recorded: "money",
  vendor_bill_payment_recorded: "money",
  // The decision, sent to the person who asked, filed where their department sees it.
  spend_decided_money: "money",
  spend_decided_maintenance: "maintenance",
  spend_decided_front_desk: "front_desk",
  spend_decided_hr: "other",

  // For the general manager only (see groupsForRole).
  spend_approval_needed: "approvals",
  refund_given: "approvals",
  big_discount_given: "approvals",
  charge_voided: "approvals",
  tips_paid_out: "approvals",
  stock_bought_direct: "approvals",
  guest_left_owing: "approvals",
  department_report_sent: "approvals",
  department_reports_in: "approvals",

  cashier_variance_flagged: "money",
  cashier_shift_left_open: "money",
  staff_shift_auto_closed: "other",
  cashier_approval_needed: "money",
  cashier_cashup_review: "money",
  // Payment confirmation (CP-8..CP-10): accounting is asked, the desk went ahead, accounting decided.
  payment_confirmation_waiting: "money",
  payment_fallback_used: "money",
  payment_confirmed: "money",
  payment_rejected: "front_desk",

  low_stock: "stock",

  outlet_low_stock: "outlets",

  po_approval_needed: "approvals",
  po_approved: "purchasing",
  po_rejected: "purchasing",
  goods_received_discrepancy: "purchasing",
  budget_threshold_reached: "purchasing",
  vendor_bill_approval_needed: "approvals",
  vendor_bill_approved: "purchasing",
  vendor_bill_rejected: "purchasing",

  // Offline changes the server flagged or refused (the "Needs attention" inbox), one type per app area.
  offline_attention_housekeeping: "housekeeping",
  offline_attention_maintenance: "maintenance",
  offline_attention_kitchen: "kitchen",
  offline_attention_stock: "stock",
  offline_attention_front_desk: "front_desk",
  offline_attention_accounts: "money",
  offline_attention_purchasing: "purchasing",
  offline_attention_staff: "other",
  offline_attention_settings: "other",
  offline_attention_other: "other",
  offline_attention_escalated: "other",
};

export function alertGroupForType(type: string): AlertGroup {
  return TYPE_GROUP[type] ?? "other";
}

const GROUP_PAGE: Record<AlertGroup, string> = {
  approvals: "approvals",
  front_desk: "frontdesk",
  housekeeping: "housekeeping",
  kitchen: "kitchen",
  maintenance: "maintenance",
  guest_services: "frontdesk/guest-services",
  money: "accounts",
  stock: "inventory/stock",
  purchasing: "procurement",
  outlets: "outlets",
  events: "events",
  assigned: "notifications",
  other: "notifications",
};

/** Alert types that open a page of their own instead of their group's main screen. */
const TYPE_PAGE: Record<string, string> = {
  spend_decided_money: "approvals",
  spend_decided_maintenance: "approvals",
  spend_decided_front_desk: "approvals",
  spend_decided_hr: "hr/payroll",
  department_report_sent: "approvals?tab=reports",
  department_reports_in: "approvals?tab=reports",
  cashier_variance_flagged: "cashier/shifts",
  cashier_shift_left_open: "cashier/shifts",
  staff_shift_auto_closed: "shifts",
  cashier_approval_needed: "cashier",
  cashier_cashup_review: "cashier/reconciliation",
  payment_confirmation_waiting: "accounts/confirmations",
  payment_fallback_used: "accounts/confirmations",
  payment_confirmed: "accounts/confirmations",
  payment_rejected: "frontdesk/folio",
  offline_attention_housekeeping: "needs-attention",
  offline_attention_maintenance: "needs-attention",
  offline_attention_kitchen: "needs-attention",
  offline_attention_stock: "needs-attention",
  offline_attention_front_desk: "needs-attention",
  offline_attention_accounts: "needs-attention",
  offline_attention_purchasing: "needs-attention",
  offline_attention_staff: "needs-attention",
  offline_attention_settings: "needs-attention",
  offline_attention_other: "needs-attention",
  offline_attention_escalated: "needs-attention",
};

/** Types that can open the one record they are about: the page, with the record's id filled in. */
const TYPE_RECORD_PAGE: Record<string, (id: string) => string> = {
  housekeeping_task_assigned: (id) => `housekeeping/my-tasks?task=${id}`,
  work_order_new: (id) => `maintenance/orders/${id}`,
  work_order_urgent: (id) => `maintenance/orders/${id}`,
  work_order_overdue: (id) => `maintenance/orders/${id}`,
  work_order_assigned: (id) => `maintenance/orders/${id}`,
  outlet_low_stock: (id) => `outlets/${id}/reorder`,
  payment_rejected: (id) => `frontdesk/folio?reservationId=${id}`,
  event_confirmed: (id) => `events/work?event=${id}`,
  event_sheet_changed: (id) => `events/work?event=${id}`,
  event_cancelled: (id) => `events/work?event=${id}`,
  event_task_due: (id) => `events/work?event=${id}`,
  event_hold_expiring: (id) => `events/${id}`,
  event_hold_released: (id) => `events/${id}`,
  event_date_free: (id) => `events/${id}`,
  event_payment_due: (id) => `events/${id}`,
  event_payment_late: (id) => `events/${id}`,
  event_final_numbers: (id) => `events/${id}`,
  event_follow_up: (id) => `events/${id}`,
  event_enquiry: (id) => `events/${id}`,
  event_quote_accepted: (id) => `events/${id}`,
  event_feedback: (id) => `events/${id}`,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page an alert opens: the record it is about when it has one, otherwise its module's main screen. */
export function alertPath(slug: string, type: string, entityId?: string | null) {
  const record = TYPE_RECORD_PAGE[type];
  if (record && entityId && UUID.test(entityId)) return `/hms/${slug}/${record(entityId)}`;
  return `/hms/${slug}/${TYPE_PAGE[type] ?? GROUP_PAGE[alertGroupForType(type)]}`;
}

/**
 * The department app an alert belongs in (ids as in pwa/apps.ts), so a tap can open the right installed app.
 * Kept here as plain strings so this file stays free of the apps module.
 */
const GROUP_APP: Record<AlertGroup, string> = {
  approvals: "manager",
  front_desk: "reception",
  guest_services: "reception",
  housekeeping: "housekeeping",
  kitchen: "kitchen",
  maintenance: "maintenance",
  money: "accounts",
  stock: "stores",
  purchasing: "purchasing",
  outlets: "outlet",
  events: "events",
  assigned: "manager",
  other: "manager",
};

export function alertAppId(type: string): string {
  return type.startsWith("cashier_") ? "cashier" : GROUP_APP[alertGroupForType(type)];
}

/**
 * Which alert groups each department role sees. A role not listed (and the owner, admins with
 * full access) sees every group, so a new role is never left blind. "approvals" is only ever for the
 * owner and the general manager.
 */
const ROLE_GROUPS: Record<string, AlertGroup[]> = {
  "Front Desk": ["front_desk", "guest_services", "housekeeping", "events"],
  Housekeeping: ["housekeeping", "guest_services", "events"],
  Maintenance: ["maintenance", "assigned", "housekeeping", "guest_services", "events"],
  "F&B Staff": ["kitchen", "stock", "guest_services", "events"],
  Kitchen: ["kitchen", "stock", "guest_services", "events"],
  Procurement: ["purchasing", "stock"],
  "Store / Inventory": ["stock", "purchasing", "events"],
  Accounts: ["money", "purchasing", "events"],
  Cashier: ["money"],
  Events: ["events", "money"],
  "HR Manager": ["other"],
};

/**
 * The groups this person sees, or null for all of them: the union of the groups of every department they hold
 * (their own plus any it absorbs). A department with no entry sees everything, so holding one makes it all.
 */
const OUTLET_GROUPS: AlertGroup[] = ["outlets"];

/** Every group but the manager's own: what a department with no list of its own sees. */
const ALL_BUT_APPROVALS: AlertGroup[] = ALERT_GROUPS.map((g) => g.key).filter((k) => k !== "approvals");
/** Sees everything, or everything but the manager's own alerts. */
const seesAllGroups = (groups: AlertGroup[] | null) => groups === null || groups === ALL_BUT_APPROVALS;

export function groupsForRole(membershipRole: string | null, departmentRoles: readonly string[]): AlertGroup[] | null {
  if (membershipRole === "owner") return null;
  if (membershipRole === "admin" && (departmentRoles.length === 0 || departmentRoles[0] === "Admin / GM" || departmentRoles[0] === "Owner")) return null;
  if (departmentRoles.length === 0) return ALL_BUT_APPROVALS;
  const union = new Set<AlertGroup>();
  for (const d of departmentRoles) {
    // A point of sale sees only its own group. Without this it would be "not listed" and see every group.
    const groups = isOutletKey(d) ? OUTLET_GROUPS : ROLE_GROUPS[d];
    if (!groups) return ALL_BUT_APPROVALS;
    for (const g of groups) union.add(g);
  }
  return [...union];
}

export function roleSeesGroup(membershipRole: string | null, departmentRoles: readonly string[], group: AlertGroup): boolean {
  const groups = groupsForRole(membershipRole, departmentRoles);
  return !groups || groups.includes(group);
}

/*
 * Point-of-sale alerts carry the outlet key as their department. Someone who sees every group (owner, admin, a
 * role with no list) sees every outlet's; anyone else sees only the outlets they hold (own or absorbed), so the
 * kiosk never hears about the book shop.
 */
export function seesOutletAlert(membershipRole: string | null, departmentRoles: readonly string[], alertDepartment: string | null): boolean {
  if (!isOutletKey(alertDepartment)) return true;
  if (seesAllGroups(groupsForRole(membershipRole, departmentRoles))) return true;
  return departmentRoles.includes(alertDepartment);
}

/** A Postgrest `.or()` filter for the same rule, or null when the person sees every outlet's alerts. */
export function outletAlertFilter(membershipRole: string | null, departmentRoles: readonly string[]): string | null {
  if (seesAllGroups(groupsForRole(membershipRole, departmentRoles))) return null;
  const held = departmentRoles.filter((d) => isOutletKey(d));
  const parts = ["department.is.null", "department.not.like.outlet:*"];
  if (held.length) parts.push(`department.in.(${held.map((k) => `"${k}"`).join(",")})`);
  return parts.join(",");
}

/** A Postgrest `.or()` filter that keeps only the groups a role sees, or null when it sees all. */
export function roleGroupFilter(groups: AlertGroup[] | null): string | null {
  // Alerts from before categories existed have none; whoever sees every group still sees those.
  if (groups === ALL_BUT_APPROVALS) return "category.is.null,category.neq.approvals";
  return groups ? `category.in.(${groups.join(",")})` : null;
}

export const isAlertGroup =(value: string): value is AlertGroup => ALERT_GROUPS.some((g) => g.key === value);
