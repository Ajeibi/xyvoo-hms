import { z } from "zod";
import { OVERRIDE_ROLES, OVERRIDE_ROLE_LABEL, type OverrideRole } from "@/lib/hms/checkin-payment-shared";

/*
 * Payment confirmation (CP-7), the pure part: safe in the browser and on the server.
 * Accounting confirms payments the desk records. For each method and place the hotel picks:
 *  - before: the action waits for accounting (or the admin's fallback once nobody answers)
 *  - later:  the action goes ahead; the payment shows as unconfirmed until accounting confirms it
 *  - none:   recorded and done
 * The HMS records payments only; it never takes them.
 */

export const CONFIRM_METHODS = ["cash", "pos", "transfer"] as const;
export type ConfirmMethod = (typeof CONFIRM_METHODS)[number];
export const CONFIRM_METHOD_LABEL: Record<ConfirmMethod, string> = { cash: "Cash", pos: "Card machine (POS)", transfer: "Bank transfer" };

/** Places with a rule of their own. "outlet" covers every outlet; `outlet:<id>` is one outlet. */
export const CONFIRM_PLACES = ["check_in", "checkout", "guest_bill", "outlet", "event"] as const;
export type ConfirmBasePlace = (typeof CONFIRM_PLACES)[number];
export type ConfirmPlace = ConfirmBasePlace | `outlet:${string}`;
export const CONFIRM_PLACE_LABEL: Record<ConfirmBasePlace, string> = {
  check_in: "Check-in",
  checkout: "Checkout",
  guest_bill: "Guest bill",
  outlet: "Outlets",
  event: "Events",
};
/** Every place follows the rules (check-in in Phase C, the rest from CP-12). */
export const ENFORCED_PLACES: readonly ConfirmBasePlace[] = CONFIRM_PLACES;
/** Places where "confirm later" is the advice: a till queue can't wait on accounting (CP-12). */
export const RECOMMEND_LATER_PLACES: readonly ConfirmBasePlace[] = ["outlet"];

export const CONFIRM_MODES = ["before", "later", "none"] as const;
export type ConfirmMode = (typeof CONFIRM_MODES)[number];
export const CONFIRM_MODE_LABEL: Record<ConfirmMode, string> = {
  before: "Confirm before continuing",
  later: "Confirm later",
  none: "No confirmation",
};

export const CONFIRM_STATES = ["recorded", "awaiting", "confirmed", "rejected", "pending_fallback"] as const;
export type ConfirmState = (typeof CONFIRM_STATES)[number];
export const CONFIRM_STATE_LABEL: Record<ConfirmState, string> = {
  recorded: "Recorded",
  awaiting: "Waiting",
  confirmed: "Confirmed",
  rejected: "Rejected",
  pending_fallback: "Went ahead unconfirmed",
};

export const FALLBACK_MODES = ["manager", "pending"] as const;
export type FallbackMode = (typeof FALLBACK_MODES)[number];
export const FALLBACK_MODE_LABEL: Record<FallbackMode, string> = {
  manager: "A manager approves with their PIN",
  pending: "Go ahead as pending, with a warning",
};
export type FallbackUsed = FallbackMode | "offline";
export const FALLBACK_LABEL: Record<FallbackUsed, string> = {
  manager: "A manager let the guest in before accounting confirmed",
  pending: "Guest let in as pending before accounting confirmed",
  offline: "Taken while the desk was offline",
};

/** Who may confirm, besides owners and admins (who always can). "accounts" is anyone in the Accounts department. */
export const CONFIRMER_ROLES = ["accounts", "accounts_head", "cashier_head"] as const;
export type ConfirmerRole = (typeof CONFIRMER_ROLES)[number];
export const CONFIRMER_ROLE_LABEL: Record<ConfirmerRole, string> = {
  accounts: "Anyone in Accounts",
  accounts_head: "Head of accounts",
  cashier_head: "Head cashier",
};

/** Who counts as a manager for the fallback: the same roles as approving a short check-in. */
export const FALLBACK_ROLES = OVERRIDE_ROLES;
export type FallbackRole = OverrideRole;
export const FALLBACK_ROLE_LABEL = OVERRIDE_ROLE_LABEL;

const HEAD_DEPARTMENT: Partial<Record<OverrideRole | ConfirmerRole, string>> = {
  front_desk_head: "Front Desk",
  cashier_head: "Cashier",
  accounts_head: "Accounts",
};

export type AccountingHours = { start: string; end: string };

export type PaymentConfirmationRules = {
  /** Only what the admin changed, keyed `${method}@${place}`; the rest follow `defaultMode`. */
  modes: Record<string, ConfirmMode>;
  fallbackMode: FallbackMode;
  fallbackAfterMinutes: number;
  /** Null: accounting is always there, only the wait time starts the fallback. */
  accountingHours: AccountingHours | null;
  fallbackRoles: FallbackRole[];
  confirmerRoles: ConfirmerRole[];
  confirmerUserIds: string[];
  rejectBlocksCheckout: boolean;
};

export const DEFAULT_PAYMENT_CONFIRMATION_RULES: PaymentConfirmationRules = {
  modes: {},
  fallbackMode: "manager",
  fallbackAfterMinutes: 10,
  accountingHours: null,
  fallbackRoles: ["admin", "front_desk_head"],
  confirmerRoles: ["accounts"],
  confirmerUserIds: [],
  rejectBlocksCheckout: true,
};

/** Before the migration has run nothing is confirmed: today's behaviour. */
export const NO_CONFIRMATION_RULES: PaymentConfirmationRules = {
  ...DEFAULT_PAYMENT_CONFIRMATION_RULES,
  modes: Object.fromEntries(
    CONFIRM_METHODS.flatMap((m) => CONFIRM_PLACES.map((p) => [modeKey(m, p), "none" as ConfirmMode])),
  ),
};

export function modeKey(method: ConfirmMethod, place: ConfirmPlace | string) {
  return `${method}@${place}`;
}

export function basePlace(place: ConfirmPlace | string): ConfirmBasePlace {
  if (place.startsWith("outlet")) return "outlet";
  return (CONFIRM_PLACES as readonly string[]).includes(place) ? (place as ConfirmBasePlace) : "guest_bill";
}

/** The plan's default: transfer at check-in and at checkout waits for accounting; everything else is confirmed later. */
export function defaultMode(method: ConfirmMethod, place: ConfirmPlace | string): ConfirmMode {
  const base = basePlace(place);
  return method === "transfer" && (base === "check_in" || base === "checkout") ? "before" : "later";
}

export function isConfirmMethod(m: unknown): m is ConfirmMethod {
  return (CONFIRM_METHODS as readonly string[]).includes(String(m));
}

/**
 * The mode for a payment: one outlet's own rule, then the rule for its place, then the default.
 * A method the rules don't know (direct bill, deposit) is never confirmed.
 */
export function modeFor(rules: PaymentConfirmationRules, method: string, place: ConfirmPlace | string): ConfirmMode {
  if (!isConfirmMethod(method)) return "none";
  const own = rules.modes[modeKey(method, place)];
  if (own) return own;
  const base = basePlace(place);
  if (base !== place) {
    const shared = rules.modes[modeKey(method, base)];
    if (shared) return shared;
  }
  return defaultMode(method, base);
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function pick<T extends string>(list: readonly T[], raw: unknown, fallback: T[]): T[] {
  if (!Array.isArray(raw)) return fallback;
  const set = new Set(raw.map(String));
  return list.filter((x) => set.has(x));
}

/** Rule rows and the settings row from the database (either may be missing) into one set of rules. */
export function normalizePaymentConfirmationRules(
  settings: Record<string, unknown> | null | undefined,
  rows: { method: string; place: string; mode: string }[] | null | undefined,
): PaymentConfirmationRules {
  const d = DEFAULT_PAYMENT_CONFIRMATION_RULES;
  const s = settings ?? {};
  const modes: Record<string, ConfirmMode> = {};
  for (const r of rows ?? []) {
    if (!isConfirmMethod(r.method)) continue;
    if (!(CONFIRM_MODES as readonly string[]).includes(r.mode)) continue;
    if (!(CONFIRM_PLACES as readonly string[]).includes(r.place) && !/^outlet:.+/.test(r.place)) continue;
    modes[modeKey(r.method, r.place)] = r.mode as ConfirmMode;
  }
  const fallbackMode = (FALLBACK_MODES as readonly string[]).includes(String(s.fallback_mode)) ? (s.fallback_mode as FallbackMode) : d.fallbackMode;
  const minutesRaw = Number(s.fallback_after_minutes);
  const fallbackAfterMinutes = Number.isFinite(minutesRaw) ? Math.min(240, Math.max(1, Math.round(minutesRaw))) : d.fallbackAfterMinutes;
  const start = typeof s.accounting_hours_start === "string" ? s.accounting_hours_start : null;
  const end = typeof s.accounting_hours_end === "string" ? s.accounting_hours_end : null;
  const accountingHours = start && end && HHMM.test(start) && HHMM.test(end) && start !== end ? { start, end } : null;
  // Owners and admins can always stand in as the manager, so they are always on the list.
  const fallbackRoles = Array.from(new Set<FallbackRole>(["admin", ...pick(FALLBACK_ROLES, s.fallback_roles, d.fallbackRoles)]));
  return {
    modes,
    fallbackMode,
    fallbackAfterMinutes,
    accountingHours,
    fallbackRoles: FALLBACK_ROLES.filter((r) => fallbackRoles.includes(r)),
    confirmerRoles: pick(CONFIRMER_ROLES, s.confirmer_roles, d.confirmerRoles),
    confirmerUserIds: Array.isArray(s.confirmer_user_ids) ? (s.confirmer_user_ids as unknown[]).map(String).filter(Boolean) : [],
    rejectBlocksCheckout: typeof s.reject_blocks_checkout === "boolean" ? s.reject_blocks_checkout : d.rejectBlocksCheckout,
  };
}

/** The changes from the defaults, as rule rows to save (a row equal to the default is not kept). */
export function ruleRowsFor(rules: PaymentConfirmationRules): { method: ConfirmMethod; place: string; mode: ConfirmMode }[] {
  const out: { method: ConfirmMethod; place: string; mode: ConfirmMode }[] = [];
  for (const [key, mode] of Object.entries(rules.modes)) {
    const [method, place] = key.split("@") as [string, string];
    if (!isConfirmMethod(method) || !place) continue;
    // An outlet's own rule is always kept (it differs from the shared outlet rule on purpose).
    if (!place.startsWith("outlet:") && mode === defaultMode(method, place)) continue;
    out.push({ method, place, mode });
  }
  return out;
}

type Person = { userId?: string | null; role: string | null | undefined; departmentRole: string | null | undefined; staffLevel: string | null | undefined };

const isOwnerOrAdmin = (p: Person) => p.role === "owner" || p.role === "admin";
const isHead = (p: Person) => Boolean(p.staffLevel) && p.staffLevel !== "staff";

/** May this person confirm or reject payments? Owners and admins always may. */
export function canConfirmPayments(rules: PaymentConfirmationRules, p: Person): boolean {
  if (isOwnerOrAdmin(p)) return true;
  if (p.userId && rules.confirmerUserIds.includes(p.userId)) return true;
  if (rules.confirmerRoles.includes("accounts") && p.departmentRole === "Accounts") return true;
  if (!isHead(p)) return false;
  return rules.confirmerRoles.some((r) => HEAD_DEPARTMENT[r] && HEAD_DEPARTMENT[r] === p.departmentRole);
}

/** May this person stand in for accounting with their PIN (the "manager approves" fallback)? */
export function canApproveFallback(rules: PaymentConfirmationRules, p: Person): boolean {
  if (isOwnerOrAdmin(p)) return true;
  if (p.departmentRole === "Admin / GM" && rules.fallbackRoles.includes("admin")) return true;
  if (!isHead(p)) return false;
  if (rules.fallbackRoles.includes("any_head")) return true;
  return rules.fallbackRoles.some((r) => HEAD_DEPARTMENT[r] && HEAD_DEPARTMENT[r] === p.departmentRole);
}

export function fallbackWho(rules: PaymentConfirmationRules): string {
  const names = rules.fallbackRoles.map((r) => FALLBACK_ROLE_LABEL[r].toLowerCase());
  if (names.length <= 1) return names[0] ?? "an owner or admin";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** Minutes since midnight in the hotel's time zone. */
export function minutesOfDay(now: Date, timeZone = "Africa/Lagos"): number {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(now);
  const h = Number(parts.find((x) => x.type === "hour")?.value ?? 0);
  const m = Number(parts.find((x) => x.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Is accounting at work now? Hours that cross midnight (22:00 to 06:00) work too. No hours set: always. */
export function withinAccountingHours(hours: AccountingHours | null, now: Date, timeZone = "Africa/Lagos"): boolean {
  if (!hours) return true;
  const t = minutesOfDay(now, timeZone);
  const s = toMinutes(hours.start);
  const e = toMinutes(hours.end);
  return s < e ? t >= s && t < e : t >= s || t < e;
}

export type FallbackWindow = {
  /** The fallback may be used now. */
  open: boolean;
  /** When it opens (ISO), from the wait time; null when it is already open. */
  opensAt: string | null;
  why: "waited" | "after_hours" | null;
};

/** For a payment that waits: may the desk use the admin's fallback yet? */
export function fallbackWindow(rules: PaymentConfirmationRules, askedAt: string | Date, now: Date, timeZone = "Africa/Lagos"): FallbackWindow {
  if (!withinAccountingHours(rules.accountingHours, now, timeZone)) return { open: true, opensAt: null, why: "after_hours" };
  const opens = new Date(new Date(askedAt).getTime() + rules.fallbackAfterMinutes * 60_000);
  if (now.getTime() >= opens.getTime()) return { open: true, opensAt: null, why: "waited" };
  return { open: false, opensAt: opens.toISOString(), why: null };
}

export type ConfirmAction = "confirm" | "reject" | "fallback";

/**
 * The state changes. Confirmed, rejected and recorded are final; a payment that went ahead on the fallback is
 * still decided by accounting afterwards.
 */
export function nextState(from: ConfirmState, action: ConfirmAction): ConfirmState | null {
  if (from === "awaiting") return action === "confirm" ? "confirmed" : action === "reject" ? "rejected" : "pending_fallback";
  if (from === "pending_fallback") return action === "confirm" ? "confirmed" : action === "reject" ? "rejected" : null;
  return null;
}

export const INBOX_FILTERS = ["waiting", "unconfirmed", "rejected", "confirmed"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export const INBOX_FILTER_LABEL: Record<InboxFilter, string> = {
  waiting: "Waiting",
  unconfirmed: "Unconfirmed",
  rejected: "Rejected",
  confirmed: "Confirmed",
};

/** Which inbox tab a payment sits under: someone at the desk waits on "waiting"; "unconfirmed" went ahead. */
export function inboxFilterFor(row: { state: ConfirmState; mode: "before" | "later" }): InboxFilter | null {
  if (row.state === "awaiting") return row.mode === "before" ? "waiting" : "unconfirmed";
  if (row.state === "pending_fallback") return "unconfirmed";
  if (row.state === "rejected") return "rejected";
  if (row.state === "confirmed") return "confirmed";
  return null;
}

/** "4 min ago", "2 h ago", "3 days ago". */
export function agoText(iso: string, now: Date = new Date()): string {
  const mins = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** What the check-in request carries for a payment that waits for accounting (CP-9). */
export const paymentConfirmationFields = {
  /** The confirmation the desk waited on; sent again with the check-in once accounting decided. */
  paymentConfirmationId: z.string().uuid().optional(),
  /** Nobody in accounting answered: the admin's fallback. */
  confirmationFallback: z.enum(FALLBACK_MODES).optional(),
  /** The manager's PIN for the "manager approves" fallback. */
  fallbackPin: z.string().trim().max(12).optional(),
};

/** What the desk polls while it waits (GET /api/hotel/payment-confirmations/[id]). */
export type ConfirmationStatus = {
  id: string;
  state: ConfirmState;
  mode: "before" | "later";
  amount: number;
  method: ConfirmMethod;
  askedAt: string;
  decidedAt: string | null;
  reason: string | null;
  fallbackMode: FallbackMode;
  fallback: FallbackWindow;
  fallbackWho: string;
  usedAt: string | null;
};

/** The settings screen's payload (PUT /api/hotel/settings/checkin-rules/confirmation). */
export const paymentConfirmationSettingsSchema = z.object({
  slug: z.string().min(1),
  modes: z.record(z.string(), z.enum(CONFIRM_MODES)),
  fallbackMode: z.enum(FALLBACK_MODES),
  fallbackAfterMinutes: z.number().int().min(1).max(240),
  accountingHours: z
    .object({ start: z.string().regex(HHMM), end: z.string().regex(HHMM) })
    .refine((h) => h.start !== h.end, "Accounting can't start and finish at the same time.")
    .nullable(),
  fallbackRoles: z.array(z.enum(FALLBACK_ROLES)).max(10),
  confirmerRoles: z.array(z.enum(CONFIRMER_ROLES)).max(10),
  confirmerUserIds: z.array(z.string().uuid()).max(50),
  rejectBlocksCheckout: z.boolean(),
});
