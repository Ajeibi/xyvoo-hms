import "@/lib/hms/zod-messages";
import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { hasFullHotelAccess, isAdminLikeRole, type HmsSectionKey } from "@/lib/hms/department-access";
import { sectionsForDepartments } from "@/lib/hms/department-merges";
import { canDoWithoutApproval, HOD_ACTION_LABELS, type HodAction } from "@/lib/hms/capabilities";
import { verifyManagerPin } from "@/lib/hms/folio";
import { attributionOf, hasOfflineApproval } from "@/lib/hms/attribution";
import { alertApprovalNeeded } from "@/lib/hms/cashier/alerts";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { loadCashierSettings, type CashierSettings } from "@/lib/hms/cashier/settings";

/*
 * Signs a caller in to a Cashier route. Access is decided by SECTION KEYS (cashier, cashier-folios...), the same
 * keys the pages use, never by the role's name: a department that is later handed those sections can use every
 * Cashier screen with no change here. The check runs on the server for every route.
 */

type Member = Exclude<Awaited<ReturnType<typeof requireHotelApiMember>>, { error: string }>;

export type CashierAuth = Member & {
  /** Sees every cashier's figures, not just their own: owners, admins, Accounts and heads of department. */
  seesAll: boolean;
  /** May review cash-ups, close someone else's shift and change settings. */
  canManage: boolean;
  /** May accept a cash-up: managers and Accounts. */
  canReview: boolean;
};

export function allowedSectionsFor(departmentRole: string | null, role: string, departmentRoles: readonly string[] = departmentRole ? [departmentRole] : []): HmsSectionKey[] | "all" {
  if (hasFullHotelAccess(role, departmentRole)) return "all";
  return sectionsForDepartments(departmentRoles);
}

/** `section` may be a list: any one of them lets the caller in (the shift screens serve the Cashier and the Front Desk). */
export async function requireCashier(slug: string | null, section: HmsSectionKey | HmsSectionKey[] = "cashier"): Promise<CashierAuth | NextResponse> {
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const allowed = allowedSectionsFor(auth.departmentRole, auth.role, auth.departmentRoles);
  const wanted = Array.isArray(section) ? section : [section];
  if (allowed !== "all" && !wanted.some((s) => allowed.includes(s))) {
    return NextResponse.json({ error: "Your role can't use the Cashier. Ask a manager if you need to." }, { status: 403 });
  }
  const full = allowed === "all";
  const accounts = auth.departmentRoles.includes("Accounts");
  const hod = auth.staffLevel === "hod";
  return {
    ...auth,
    seesAll: full || accounts || hod,
    canManage: full || hod,
    canReview: full || accounts || hod,
  };
}

export function isFailure(v: CashierAuth | NextResponse): v is NextResponse {
  return v instanceof NextResponse;
}

/** The hotel's currency, display name and Cashier settings, which almost every route needs. */
export async function cashierContext(auth: CashierAuth): Promise<{ currency: string; hotelName: string; settings: CashierSettings }> {
  const currency = normalizePricingSetup(auth.tenant.pricing_setup).currency;
  const hotelName = auth.tenant.display_name?.trim() || auth.tenant.name?.trim() || "Hotel";
  return { currency, hotelName, settings: await loadCashierSettings(auth.service, auth.tenant.id, currency) };
}

export type Approver = { userId: string | null; name: string };
export type ApprovalResult = { ok: true; approver: Approver | null } | { ok: false; response: NextResponse };

/**
 * Voids, discounts over the limit and rate changes: a head of department (or an owner or admin) acts on their own; a
 * cashier needs a manager's PIN, which also says who approved. The approver is returned to be logged.
 * Refunds are stricter, the same rule as a refund from the guest's bill (folio/refunds): everyone but an owner or
 * admin needs a manager's PIN, heads of department included.
 */
export async function requireApproval(auth: CashierAuth, action: HodAction, pin?: string | null, what?: { id: string; text: string }): Promise<ApprovalResult> {
  const own =
    action === "refund"
      ? isAdminLikeRole(auth.role)
      : await canDoWithoutApproval(auth.service, {
          tenantId: auth.tenant.id,
          membershipRole: auth.role,
          staffLevel: auth.staffLevel,
          departmentRole: auth.departmentRole,
          departmentRoles: auth.departmentRoles,
          action,
        });
  if (own) return { ok: true, approver: null };
  const label = HOD_ACTION_LABELS[action].label.toLowerCase();
  if (!pin?.trim() && !hasOfflineApproval(auth.service)) {
    // Tell the managers someone is waiting for them.
    if (what) await alertApprovalNeeded({ tenantId: auth.tenant.id, entityId: what.id, cashierName: auth.actor.name, what: what.text });
    return { ok: false, response: NextResponse.json({ error: `A manager has to approve ${label}. Ask them to key in their PIN.`, requiresPin: true }, { status: 403 }) };
  }
  const ok = await verifyManagerPin(auth.service, auth.tenant.id, pin ?? undefined, auth.role);
  if (!ok) return { ok: false, response: NextResponse.json({ error: "That manager PIN isn't right.", requiresPin: true }, { status: 403 }) };
  const approver = attributionOf(auth.service)?.approver ?? null;
  return { ok: true, approver: approver ? { userId: approver.userId, name: approver.name } : { userId: null, name: "Manager PIN" } };
}
