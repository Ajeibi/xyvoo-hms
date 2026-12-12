import { queueableMetaSchema } from "@/lib/hms/pwa/queueable";

/*
 * Server side of the Reception requests and notes that can be sent from a device (guest/housekeeping request,
 * guest note, room note): their age limit, their extra fields and the clash message.
 * Check-in, check-out, room assignment and payments have their own rules (OF-6/OF-7). Never queueable: refunds.
 */

/** Actions older than this are refused (hours). A shift is 8 hours, so half a day is the limit. */
export const RC_MAX_ACTION_AGE_HOURS = 12;

export const rcMetaSchema = queueableMetaSchema;

/**
 * Why a request or note made offline can't go ahead, as a plain sentence for the review list. null = fine.
 * Only used for actions that carry a clientRef (made on a device), so the normal online screens behave as before.
 */
export function stayConflictMessage(stay: { status: string; confirmation_code?: string } | null, what: string): string | null {
  if (!stay) return `This booking is no longer there, so the ${what} was not saved. Tell the front desk lead if it still matters.`;
  if (stay.status === "checked_out") return `The guest has already checked out, so the ${what} was not saved. Tell the front desk lead if it still matters.`;
  if (stay.status === "cancelled" || stay.status === "no_show") return `This booking was ${stay.status === "no_show" ? "marked no-show" : "cancelled"}, so the ${what} was not saved.`;
  return null;
}
