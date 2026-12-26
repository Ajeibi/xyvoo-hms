import { DEFAULT_FB_TIME_ZONE } from "@/lib/hms/fb-price-rules";
import { recordAudit } from "@/lib/hms/audit";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { departmentScopeForRole } from "@/lib/hms/guest-services-rbac";
import { sendAlert, type AlertInput, type AlertSeverity } from "@/lib/hms/alerts";

export type NotificationSeverity = AlertSeverity;

/** Postgrest `.or()` filter restricting notifications to what a department-scoped viewer
 * (Housekeeping/Maintenance/F&B) should see — their own department's targeted notifications,
 * plus untargeted/tenant-wide ones. Null when the viewer isn't department-scoped (Front Desk,
 * Manager, Admin), who continue to see everything, unchanged from before department targeting
 * existed. */
export function notificationVisibilityFilter(departmentRole: string | null): string | null {
  const scope = departmentScopeForRole(departmentRole);
  if (!scope) return null;
  return `department.is.null,department.eq.${scope}`;
}

export type EmitNotificationInput = AlertInput;

/** Kept so existing callers keep working; it is `sendAlert` (src/lib/hms/alerts.ts) underneath. */
export async function emitNotification(input: EmitNotificationInput) {
  await sendAlert(input);
}

export type AuditLogInput = {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
};

export async function writeAuditLog(input: AuditLogInput) {
  // The shared writer adds the person's name and department and the approver; see src/lib/hms/audit.ts.
  await recordAudit(createServerSupabaseClient(), {
    tenantId: input.tenantId,
    actor: { userId: input.actorUserId },
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    before: input.before ?? null,
    after: input.after ?? null,
  });
}

/** Plain words for the booking-history actions staff see most; anything else reads as its name with spaces. */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  event_lost: "marked the event as lost",
  event_damage: "recorded damage at the event",
  event_discount: "changed the event discount",
  event_extra_time: "added extra time to the event",
  event_feedback_asked: "asked for feedback on the event",
  event_follow_up: "set the event follow-up",
  event_rooms: "changed the rooms for the event",
  reservation_created: "made the booking",
  reservation_changed: "changed the booking",
  reservation_cancelled: "cancelled the booking",
  reservation_notes_updated: "updated the booking notes",
  check_in: "checked the guest in",
  checkout_completed: "checked the guest out",
  no_show: "marked the booking a no-show",
  no_show_reopened: "reopened the no-show",
  room_assignment_changed: "changed the room",
  room_unassigned: "took the room off the booking",
  room_moved: "moved the guest to another room",
  deposit_taken: "took a deposit",
  deposits_moved_to_bill: "moved the deposits to the bill",
  checkin_payment_taken: "took a payment at check-in",
  checkin_payment_override: "let the guest in without the payment",
  checkin_discount_approved: "approved a discount at check-in",
  registration_card_signed: "had the registration card signed",
  key_issued: "issued a room key",
  key_revoked: "cancelled a room key",
  id_photo_added: "added an ID photo",
  id_photo_removed: "removed an ID photo",
  guest_matched_at_check_in: "matched the guest to an earlier stay",
  stay_credit_limit_set: "set the credit limit",
  stay_agent_set: "set the travel agent",
  welcome_note_added: "added a welcome note",
  note_added: "added a note",
  group_check_in: "checked the group in",
  folio_charge_posted: "posted a charge",
  folio_payment_posted: "recorded a payment",
  folio_refund_recorded: "recorded a refund",
  folio_line_voided: "voided a bill line",
  folio_discount_applied: "gave a discount",
  folio_charge_transferred: "moved a charge",
  folio_extra_nights_charged: "charged extra nights",
  folio_extra_nights_confirmed: "confirmed extra nights",
  folio_early_checkout_adjustment: "credited unused nights",
  folio_fx_payment_posted: "recorded a foreign-currency payment",
  cash_float_opened: "opened the cash float",
  cash_float_closed: "closed the cash float",
  fb_order_paid: "took payment for the food order",
  fb_order_charged_to_room: "charged the food order to the room",
  room_priority_clean: "asked for the room to be cleaned first",
  room_unlock: "unlocked the room door",
  parcel_received: "took in a parcel",
  parcel_collected: "handed over a parcel",
  pin_failed: "typed a wrong PIN",
  pin_locked: "was locked out after too many wrong PINs",
  password_unlock: "unlocked the screen with a password",
  pin_switch: "switched in with a PIN",
  approval_failed: "typed a wrong PIN for an approval",
  housekeeping_inspection_passed: "passed a room at inspection",
  housekeeping_inspection_failed: "failed a room at inspection",
  no_show_night_audit: "marked the booking a no-show at night audit",
  no_show_night_audit_auto: "marked the booking a no-show at night audit",
  night_audit_run: "ran the night audit",
};

/** Short forms used in action names, as the words staff use. */
const AUDIT_WORDS: Record<string, string> = { fb: "food", folio: "bill", po: "purchase order", hr: "HR", id: "ID", pin: "PIN", ic: "IC", fx: "foreign-currency", wht: "WHT", hod: "department head" };

const AUDIT_VERB = /(?:ed|sent|made|set|taken|split|bought|undone|paid)$/;

export function auditActionLabel(action: string): string {
  const known = AUDIT_ACTION_LABELS[action];
  if (known) return known;
  const words = action.split("_").filter(Boolean).map((w) => AUDIT_WORDS[w] ?? w);
  const verb = words.at(-1) ?? "";
  // "waitlist_entry_updated" reads as "updated the waitlist entry".
  if (words.length > 1 && AUDIT_VERB.test(verb)) return `${verb} the ${words.slice(0, -1).join(" ")}`;
  return words.join(" ");
}

/** A stored code such as "vacant_clean" as words: "vacant clean". */
const plainWords = (code: unknown) => String(code).replace(/[_-]+/g, " ").trim();

export function formatAuditMessage(params: {
  actorName: string;
  action: string;
  entityType: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  createdAt: string;
  /** The hotel's time zone. */
  timeZone?: string;
}) {
  const time = new Date(params.createdAt).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: params.timeZone ?? DEFAULT_FB_TIME_ZONE,
  });
  if (params.entityType === "room_unit" && params.before?.status && params.after?.status && params.before.status !== params.after.status) {
    return `${params.actorName} changed Room ${params.after.room_code ?? params.before.room_code ?? "?"} from ${plainWords(params.before.status)} to ${plainWords(params.after.status)} at ${time}`;
  }
  return `${params.actorName} ${auditActionLabel(params.action)} at ${time}`;
}
