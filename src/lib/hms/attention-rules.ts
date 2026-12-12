/*
 * The "Needs attention" inbox (offline plan OF-5, section 7): plain rules shared by the server and the screen.
 * Nothing here touches the database, so it can be used in the browser and tested on its own.
 */

/** Why an item is in the inbox. */
export type AttentionReason = "needs_attention" | "conflict" | "too_old" | "left_on_device";
export type AttentionStatus = "open" | "resolved" | "approved" | "discarded";

/** Open this long, an item is passed to the managers (plan section 7). */
export const ATTENTION_ESCALATE_HOURS = 24;

export const ATTENTION_REASON_LABEL: Record<AttentionReason, string> = {
  needs_attention: "Saved, with a note",
  conflict: "Someone changed it first",
  too_old: "Waited too long",
  left_on_device: "Left on a device",
};

/** The app area an action belongs to, from its kind ("hk-task-complete" → housekeeping). */
export type AttentionArea =
  | "housekeeping"
  | "maintenance"
  | "kitchen"
  | "stock"
  | "front_desk"
  | "accounts"
  | "purchasing"
  | "staff"
  | "settings"
  | "other";

/** What the person did, in words, for the "What was done offline" side of an item. */
const ACTION_LABEL: Record<string, string> = {
  "hk-task-complete": "Marked the room cleaned",
  "hk-task-advance": "Moved the cleaning task on",
  "hk-task-raise": "Raised a cleaning task",
  "hk-guest-request-done": "Marked a guest request done",
  "fb-order": "Sent an order",
  "inventory-count-sheet": "Saved a stock count",
  "inventory-waste-draft": "Logged waste",
  "inventory-receiving-draft": "Received stock",
  "maintenance-new-fault": "Reported a fault",
  "maintenance-start": "Started a work order",
  "maintenance-hold": "Put a work order on hold",
  "maintenance-complete": "Finished a work order",
  "maintenance-comment": "Added a note to a work order",
  "accounts-journal": "Posted a journal entry",
  "accounts-journal-reverse": "Reversed a journal entry",
  "procurement-receive": "Received goods against a purchase order",
  "staff-record": "Changed a staff record",
  "staff-status": "Changed a staff member's status",
  "settings-hr": "Changed the HR settings",
  "settings-rate-plan": "Changed a rate plan",
};

export function attentionActionLabel(kind: string): string {
  if (ACTION_LABEL[kind]) return ACTION_LABEL[kind];
  if (kind.startsWith("kitchen-")) return `Marked an order item ${kind.slice(8).replace(/_/g, " ")}`;
  const words = kind.replace(/^(hk|fb|rc)-/, "").replace(/[-_]/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "A change";
}

export function attentionAreaForKind(kind: string): AttentionArea {
  if (kind.startsWith("hk-")) return "housekeeping";
  if (kind.startsWith("maintenance-")) return "maintenance";
  if (kind.startsWith("kitchen-") || kind.startsWith("fb-")) return "kitchen";
  if (kind.startsWith("inventory-")) return "stock";
  if (kind.startsWith("rc-")) return "front_desk";
  if (kind.startsWith("accounts-")) return "accounts";
  if (kind.startsWith("procurement-")) return "purchasing";
  if (kind.startsWith("staff-")) return "staff";
  if (kind.startsWith("settings-")) return "settings";
  return "other";
}

export const ATTENTION_AREA_LABEL: Record<AttentionArea, string> = {
  housekeeping: "Housekeeping",
  maintenance: "Maintenance",
  kitchen: "Restaurant, bar and kitchen",
  stock: "Stores",
  front_desk: "Front desk",
  accounts: "Accounts",
  purchasing: "Purchasing",
  staff: "Staff records",
  settings: "Settings",
  other: "Other",
};

/**
 * The alert type raised for a new item, one per area, so it reaches the people whose alert groups cover that
 * area (see notification-catalogue.ts). It is addressed to the person who made the change, so other staff in
 * the department don't get it; their head of department does.
 */
export function attentionAlertType(kind: string): string {
  return `offline_attention_${attentionAreaForKind(kind)}`;
}

export const ATTENTION_ESCALATED_ALERT = "offline_attention_escalated";

/** Who is looking: their role at the hotel and their department(s). */
export type AttentionViewer = {
  userId: string;
  /** owner, admin, member... */
  role: string | null;
  departmentRole: string | null;
  /** Their own department plus any it absorbs. */
  departmentRoles: readonly string[];
  staffLevel: "hod" | "staff" | null;
};

/** Owners and general managers see (and can approve) every item. */
export function isAttentionManager(v: Pick<AttentionViewer, "role" | "departmentRole">): boolean {
  return v.role === "owner" || (v.role === "admin" && (!v.departmentRole || v.departmentRole === "Admin / GM" || v.departmentRole === "Owner"));
}

/** The person who made the change, their head of department, and managers (plan section 7). */
export function canSeeAttention(v: AttentionViewer, item: { created_by: string | null; department: string | null }): boolean {
  if (isAttentionManager(v)) return true;
  if (item.created_by && item.created_by === v.userId) return true;
  return v.staffLevel === "hod" && Boolean(item.department) && v.departmentRoles.includes(item.department as string);
}

/**
 * A Postgrest `.or()` filter with the same rule, or null for a manager (sees everything).
 * Department names can hold spaces and slashes ("Store / Inventory"), so they are quoted.
 */
export function attentionVisibilityFilter(v: AttentionViewer): string | null {
  if (isAttentionManager(v)) return null;
  const parts = [`created_by.eq.${v.userId}`];
  if (v.staffLevel === "hod" && v.departmentRoles.length) {
    parts.push(`department.in.(${v.departmentRoles.map((d) => `"${d.replace(/"/g, "")}"`).join(",")})`);
  }
  return parts.join(",");
}

/** A settings clash held with both versions, where the department's head picks one (plan section 6, OF-9). */
export function isPickItem(item: { reason: AttentionReason; detail?: Record<string, unknown> | null }): boolean {
  return item.reason === "conflict" && item.detail?.pick === true;
}

/**
 * Who may send a held change again: a manager for one refused for its age or left on a signed-out device; a manager or the head of its
 * department for a settings clash (choosing the offline change over the current one).
 */
export function canApproveAttention(
  who: { manager: boolean; hodOf: string | null },
  item: { reason: AttentionReason; department: string | null; detail?: Record<string, unknown> | null },
): boolean {
  // Too old, or left on a device that was signed out before it was sent (OF-11): a manager sends it.
  if (item.reason === "too_old" || item.reason === "left_on_device") return who.manager;
  if (isPickItem(item)) return who.manager || (Boolean(who.hodOf) && who.hodOf === item.department);
  return false;
}

/** What a viewer may do with an open item. */
export function attentionActions(
  v: AttentionViewer,
  item: { reason: AttentionReason; status: AttentionStatus; endpoint: string | null; department?: string | null; detail?: Record<string, unknown> | null },
) {
  if (item.status !== "open") return { resolve: false, discard: false, approve: false };
  const who = {
    manager: isAttentionManager(v),
    hodOf: v.staffLevel === "hod" && item.department && v.departmentRoles.includes(item.department) ? item.department : null,
  };
  return {
    // "Done": the person checked it (accepted the price difference, redid the change by hand, kept the current one).
    resolve: true,
    // "Discard": the change is not wanted after all.
    discard: true,
    // "Approve and send" (too old) or "Use the offline change" (settings clash), when the route is known.
    approve: Boolean(item.endpoint) && canApproveAttention(who, { reason: item.reason, department: item.department ?? null, detail: item.detail }),
  };
}

/**
 * Whether `path` (the real URL an action was sent to) fits the route pattern its handler names
 * ("/api/hotel/tasks/[id]/complete"). Keeps an approved resend on the same route it came from.
 */
export function pathFitsEndpoint(pattern: string, path: string): boolean {
  if (!path.startsWith("/api/hotel/") && !path.startsWith("/api/hms/")) return false;
  if (/[?#]|\.\./.test(path)) return false;
  const re = new RegExp(`^${pattern.split(/\[[^\]]+\]/).map((s) => s.replace(/[.*+?^${}()|\\]/g, "\\$&")).join("[A-Za-z0-9-]+")}$`);
  return re.test(path);
}

/** Open past the escalation limit and not yet passed on. */
export function shouldEscalate(item: { status: AttentionStatus; created_at: string; escalated_at: string | null }, now: Date): boolean {
  return item.status === "open" && !item.escalated_at && now.getTime() - new Date(item.created_at).getTime() >= ATTENTION_ESCALATE_HOURS * 3_600_000;
}
