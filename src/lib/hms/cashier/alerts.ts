import { hotelDateTime } from "@/lib/hms/business-date";
import { sendAlert } from "@/lib/hms/alerts";

/*
 * The Cashier's alerts. They go to the person they are about (assigneeUserId), so a cashier's own login only
 * hears about their own shift, and their head of department, owners and admins hear about everyone's.
 * See notification-catalogue.ts for the group they belong to and the page each one opens.
 */

const fmt = (n: number) => n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function alertVarianceFlagged(p: { tenantId: string; shiftId: string; cashierId: string | null; cashierName: string; variance: number; reason: string }) {
  return sendAlert({
    tenantId: p.tenantId,
    type: "cashier_variance_flagged",
    title: `Cash variance to review: ${p.cashierName}`,
    body: `${p.cashierName} closed a shift ${p.variance < 0 ? "short" : "over"} by ${fmt(Math.abs(p.variance))}. Reason given: ${p.reason || "none"}.`,
    severity: "warning",
    entityType: "cash_float_session",
    entityId: p.shiftId,
    assigneeUserId: p.cashierId,
    dedupeHours: 1,
  });
}

export async function alertShiftLeftOpen(p: { tenantId: string; shiftId: string; cashierId: string | null; cashierName: string; openedAt: string; timeZone: string }) {
  return sendAlert({
    tenantId: p.tenantId,
    type: "cashier_shift_left_open",
    title: `Shift left open: ${p.cashierName}`,
    body: `${p.cashierName} opened a shift on ${hotelDateTime(p.openedAt, p.timeZone)} and has not closed it. Count the cash and close it.`,
    severity: "warning",
    entityType: "cash_float_session",
    entityId: p.shiftId,
    assigneeUserId: p.cashierId,
    dedupeHours: 12,
  });
}

export async function alertApprovalNeeded(p: { tenantId: string; entityId: string; cashierName: string; what: string }) {
  return sendAlert({
    tenantId: p.tenantId,
    type: "cashier_approval_needed",
    title: `Approval needed: ${p.what}`,
    body: `${p.cashierName} needs a manager to approve ${p.what}. They can do it at the Cashier with a manager PIN.`,
    severity: "info",
    entityType: "cashier_approval",
    entityId: p.entityId,
    dedupeHours: 1,
  });
}

export async function alertCashupReview(p: { tenantId: string; cashupId: string; cashierName: string; businessDate: string; variance: number }) {
  return sendAlert({
    tenantId: p.tenantId,
    type: "cashier_cashup_review",
    title: `Cash-up waiting: ${p.cashierName}, ${p.businessDate}`,
    body: `${p.cashierName} submitted the cash-up for ${p.businessDate}${Math.abs(p.variance) >= 0.01 ? ` with a variance of ${fmt(p.variance)}` : ""}. Review it and accept it.`,
    severity: Math.abs(p.variance) >= 0.01 ? "warning" : "info",
    entityType: "cashier_cashup",
    entityId: p.cashupId,
  });
}
