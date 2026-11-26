import { alertAppId, alertGroupForType, alertPath, ALERT_GROUPS } from "@/lib/hms/notification-catalogue";

/*
 * What a push notification carries. It travels through the phone maker's push service, so it holds only
 * what the person needs to know to open the app: a task, a ticket, a work order. Anything that could name
 * a guest or show money (arrivals, requests, payments, balances) is replaced by a plain line, and the
 * detail is read in the app after signing in. Pure, so it can be tested.
 */

/** Alert types whose own title and text are operational (a room, a dish count, a fault) and safe to show. */
const DETAIL_TYPES = new Set([
  "housekeeping_task_assigned",
  "priority_clean",
  "housekeeping_priority_overdue",
  "housekeeping_inspection_failed",
  "room_ready",
  "room_status",
  "room_blocked",
  "maintenance",
  "kitchen_ticket_new",
  "work_order_new",
  "work_order_urgent",
  "work_order_overdue",
  "work_order_assigned",
  "low_stock",
]);

export type PushInput = {
  type: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  slug: string;
  entityId?: string | null;
};

export type PushPayload = {
  title: string;
  body: string;
  /** Page to open on tap. */
  url: string;
  tag: string;
  /** Department app this alert belongs in. */
  app: string;
  severity: PushInput["severity"];
};

export function buildPushPayload(m: PushInput): PushPayload {
  const group = ALERT_GROUPS.find((g) => g.key === alertGroupForType(m.type))?.label ?? "XYVOO";
  const detailed = DETAIL_TYPES.has(m.type);
  const urgent = m.severity === "critical" ? "Urgent: " : "";
  return {
    title: detailed ? m.title.slice(0, 80) : `${urgent}${group}`,
    body: detailed ? m.body.slice(0, 160) : "You have a new alert. Open XYVOO to see it.",
    url: alertPath(m.slug, m.type, m.entityId),
    // One notification per record, so three tasks are three notifications, not one that keeps being replaced.
    tag: `hms-${m.type}${m.entityId ? `-${m.entityId}` : ""}`,
    app: alertAppId(m.type),
    severity: m.severity,
  };
}
