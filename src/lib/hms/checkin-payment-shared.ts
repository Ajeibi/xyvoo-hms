import { z } from "zod";
import { DEPOSIT_KINDS } from "@/lib/hms/folio-deposits-shared";

/*
 * Payment before check-in (CP-4). What a guest must have paid before they get a key.
 *
 * This is not the booking deposit rule in folio-deposits.ts: that one says what to collect when a booking is
 * made. This one says what must be paid by the time the guest checks in, and booking deposits may count
 * towards it. Pure, so the desk, the offline desk and the server all work it out the same way.
 */

export const DUE_KINDS = [...DEPOSIT_KINDS, "full"] as const;
export type DueKind = (typeof DUE_KINDS)[number];

export const DUE_KIND_LABEL: Record<DueKind, string> = {
  none: "Nothing",
  fixed: "A fixed amount",
  percent: "A share of the stay",
  first_night: "The first night",
  full: "The whole stay",
};

/** Who may let a guest in without the amount paid. Owners and admins always can. */
export const OVERRIDE_ROLES = ["admin", "front_desk_head", "cashier_head", "accounts_head", "any_head"] as const;
export type OverrideRole = (typeof OVERRIDE_ROLES)[number];

export const OVERRIDE_ROLE_LABEL: Record<OverrideRole, string> = {
  admin: "Owners and admins",
  front_desk_head: "Head of front office",
  cashier_head: "Head cashier",
  accounts_head: "Head of accounts",
  any_head: "Any head of department",
};

const HEAD_DEPARTMENT: Partial<Record<OverrideRole, string>> = {
  front_desk_head: "Front Desk",
  cashier_head: "Cashier",
  accounts_head: "Accounts",
};

export type CheckInPaymentRules = {
  dueKind: DueKind;
  /** The amount for "fixed", the percent for "percent"; unused otherwise. */
  dueValue: number;
  /** Deposits paid when booking count towards what is due. */
  countBookingDeposits: boolean;
  /** Guests whose bill goes to a company (direct bill) need pay nothing at the desk. */
  companyBilledExempt: boolean;
  overrideRoles: OverrideRole[];
  overrideReasonRequired: boolean;
};

export const DEFAULT_CHECKIN_PAYMENT_RULES: CheckInPaymentRules = {
  dueKind: "none",
  dueValue: 0,
  countBookingDeposits: true,
  companyBilledExempt: true,
  overrideRoles: ["admin", "front_desk_head"],
  overrideReasonRequired: true,
};

function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

/** Cleans what was stored or sent: unknown kinds fall back to nothing due, values are kept in range. */
export function normalizeCheckInPaymentRules(raw: Partial<Record<keyof CheckInPaymentRules, unknown>> | null | undefined): CheckInPaymentRules {
  const d = DEFAULT_CHECKIN_PAYMENT_RULES;
  if (!raw) return { ...d, overrideRoles: [...d.overrideRoles] };
  const kind = (DUE_KINDS as readonly string[]).includes(String(raw.dueKind)) ? (raw.dueKind as DueKind) : d.dueKind;
  let value = Number(raw.dueValue);
  if (!Number.isFinite(value) || value < 0) value = 0;
  if (kind === "percent") value = Math.min(100, value);
  if (kind === "none" || kind === "first_night" || kind === "full") value = 0;
  const roles = Array.isArray(raw.overrideRoles)
    ? (raw.overrideRoles as unknown[]).filter((r): r is OverrideRole => (OVERRIDE_ROLES as readonly string[]).includes(String(r)))
    : d.overrideRoles;
  // Owners and admins can always approve, so they are always on the list.
  const overrideRoles = Array.from(new Set<OverrideRole>(["admin", ...roles]));
  return {
    dueKind: kind,
    dueValue: roundMoney(value),
    countBookingDeposits: typeof raw.countBookingDeposits === "boolean" ? raw.countBookingDeposits : d.countBookingDeposits,
    companyBilledExempt: typeof raw.companyBilledExempt === "boolean" ? raw.companyBilledExempt : d.companyBilledExempt,
    overrideRoles: OVERRIDE_ROLES.filter((r) => overrideRoles.includes(r)),
    overrideReasonRequired: typeof raw.overrideReasonRequired === "boolean" ? raw.overrideReasonRequired : d.overrideReasonRequired,
  };
}

/** What the rule asks for on a stay of this size, before anything paid is counted. */
export function requiredBeforeCheckIn(rules: CheckInPaymentRules, stay: { stayTotal: number; nights: number }): number {
  const total = Math.max(0, Number(stay.stayTotal) || 0);
  let required = 0;
  switch (rules.dueKind) {
    case "fixed":
      required = rules.dueValue;
      break;
    case "percent":
      required = (total * rules.dueValue) / 100;
      break;
    case "first_night":
      required = total / Math.max(1, Math.round(Number(stay.nights) || 1));
      break;
    case "full":
      required = total;
      break;
    default:
      required = 0;
  }
  return roundMoney(Math.min(total, Math.max(0, required)));
}

export type CheckInAmountDue = {
  /** What must be paid before the key. 0 when nothing is due or the guest is exempt. */
  required: number;
  /** What counts as paid towards it. */
  paid: number;
  /** What is still to pay (never below 0). */
  short: number;
  /** Why nothing is asked of this guest, when that is so. */
  exempt: "company_billed" | null;
};

/**
 * What a guest must pay before check-in, and what is still short.
 * `depositsPaid` is what was paid when booking (counted only when the rule says so); `paidAtCheckIn` is what
 * was paid at the desk for this check-in, which always counts.
 */
export function checkinAmountDue(
  rules: CheckInPaymentRules,
  stay: { stayTotal: number; nights: number; companyBilled?: boolean },
  depositsPaid: number,
  paidAtCheckIn = 0,
): CheckInAmountDue {
  const paid = roundMoney((rules.countBookingDeposits ? Math.max(0, Number(depositsPaid) || 0) : 0) + Math.max(0, Number(paidAtCheckIn) || 0));
  if (stay.companyBilled && rules.companyBilledExempt && rules.dueKind !== "none") {
    return { required: 0, paid, short: 0, exempt: "company_billed" };
  }
  const required = requiredBeforeCheckIn(rules, stay);
  const short = roundMoney(Math.max(0, required - paid));
  return { required, paid, short: short < 0.01 ? 0 : short, exempt: null };
}

/** Whether a member of staff may let a guest in short, under these rules. */
export function canOverrideCheckInPayment(
  rules: CheckInPaymentRules,
  person: { role: string | null | undefined; departmentRole: string | null | undefined; staffLevel: string | null | undefined },
): boolean {
  if (person.role === "owner" || person.role === "admin") return true;
  if (person.departmentRole === "Admin / GM" && rules.overrideRoles.includes("admin")) return true;
  const isHead = Boolean(person.staffLevel) && person.staffLevel !== "staff";
  if (!isHead) return false;
  if (rules.overrideRoles.includes("any_head")) return true;
  return rules.overrideRoles.some((r) => HEAD_DEPARTMENT[r] && HEAD_DEPARTMENT[r] === person.departmentRole);
}

/** Who may approve, in words, for the desk's message. */
export function overrideWho(rules: CheckInPaymentRules): string {
  const names = rules.overrideRoles.map((r) => OVERRIDE_ROLE_LABEL[r].toLowerCase());
  if (names.length <= 1) return names[0] ?? "an owner or admin";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** One line on what the rule asks for, for the settings screen. */
export function describeDueRule(rules: CheckInPaymentRules, formatMoney: (n: number) => string = (n) => n.toLocaleString("en-NG")): string {
  switch (rules.dueKind) {
    case "fixed":
      return `${formatMoney(rules.dueValue)} before check-in (never more than the stay)`;
    case "percent":
      return `${rules.dueValue}% of the stay before check-in`;
    case "first_night":
      return "The first night's charge before check-in";
    case "full":
      return "The whole stay before check-in";
    default:
      return "Nothing has to be paid before check-in";
  }
}

/** Ways money is taken at the desk for check-in (recorded only, never taken by the HMS). */
export const CHECKIN_PAY_METHODS = ["cash", "pos", "transfer"] as const;
export type CheckInPayMethod = (typeof CHECKIN_PAY_METHODS)[number];
export const CHECKIN_PAY_METHOD_LABEL: Record<CheckInPayMethod, string> = { cash: "Cash", pos: "Card machine (POS)", transfer: "Bank transfer" };

export const checkInPaymentSchema = z.object({
  amount: z.number().positive().max(1_000_000_000),
  method: z.enum(CHECKIN_PAY_METHODS),
  reference: z.string().trim().max(120).optional(),
  posTerminalId: z.string().uuid().optional().nullable(),
});
export type CheckInPayment = z.infer<typeof checkInPaymentSchema>;

/** What a check-in request may carry for this rule. `approvalPin` is stripped before offline queuing (OF-8). */
export const checkInPaymentFields = {
  checkInPayment: checkInPaymentSchema.optional(),
  approvalPin: z.string().trim().max(12).optional(),
  overrideReason: z.string().trim().max(300).optional(),
  /** The desk chose to check the guest in without the amount due (an owner or admin signed in needs no PIN). */
  overridePayment: z.boolean().optional(),
};

/** The shape the offline desk keeps for each arrival, so it can ask for the money without the server. */
export type OfflineCheckInDue = {
  required: number;
  paid: number;
  short: number;
  exempt: "company_billed" | null;
  reasonRequired: boolean;
};
