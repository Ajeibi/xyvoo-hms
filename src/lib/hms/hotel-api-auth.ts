import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { effectiveDepartmentRole, readHotelMembership } from "@/lib/hms/membership-role";
import { type HmsSectionKey } from "@/lib/hms/department-access";
import { effectiveDepartments, reachesAnySection } from "@/lib/hms/department-merges";
import { loadDepartmentMerges } from "@/lib/hms/department-merges-store";
import { resolveEffectiveUser } from "@/lib/hms/active-person";
import { actorDisplayName, attributedService, type Actor } from "@/lib/hms/attribution";
import { verifyPersonalApproval } from "@/lib/hms/approvals";
import { canDoWithoutApproval, HOD_ACTION_LABELS, type HodAction } from "@/lib/hms/capabilities";

export async function requireHotelApiMember(slug: string) {
  // Every save passes through here, so the lookups that don't need each other run together.
  const [user, tenant] = await Promise.all([getSessionUser(), getHotelTenantBySlug(slug)]);
  if (!user) return { error: "Unauthorized" as const, status: 401 as const };
  if (!tenant) return { error: "Tenant not found." as const, status: 404 as const };

  const service = createServerSupabaseClient();

  // On a shared screen the person whose PIN is active is the one acting; a locked screen does nothing.
  const effective = await resolveEffectiveUser(tenant.id, user.id);
  if (effective.locked) {
    return { error: "This screen is locked. Enter your PIN to carry on." as const, status: 423 as const };
  }
  const [membership, sessionMembership, merges] = await Promise.all([
    readHotelMembership(service, tenant.id, effective.userId),
    effective.switched ? readHotelMembership(service, tenant.id, user.id) : null,
    loadDepartmentMerges(tenant.id),
  ]);

  if (!membership) return { error: "Forbidden" as const, status: 403 as const };

  // The login the screen was signed in with must itself still be in good standing.
  if (effective.switched) {
    if (!sessionMembership || sessionMembership.status === "suspended") {
      return { error: "This login is suspended. Ask your manager." as const, status: 403 as const };
    }
  }

  // A suspended login is signed out and shut out of every route at once.
  if (membership.status === "suspended") {
    return { error: "This login is suspended. Ask your manager." as const, status: 403 as const };
  }
  // A new login can do nothing until it has replaced its temporary password.
  if (membership.mustChangePassword) {
    return { error: "Change your temporary password first." as const, status: 403 as const };
  }

  // The department role at this hotel: the membership's (metadata only for an old HOD login that has none).
  // The acting person: the signed-in login, or whoever switched in by PIN (then nothing of the login's own metadata applies).
  const acting: typeof user = effective.switched
    ? { id: effective.userId, email: undefined, user_metadata: effective.name ? { full_name: effective.name } : {}, app_metadata: {} }
    : user;
  const departmentRole = effectiveDepartmentRole(membership, acting.user_metadata);
  // Their own department plus what it absorbs (the hotel's merge setting), worked out here and never taken from the request.
  const departmentRoles = effectiveDepartments(departmentRole, merges);

  // Who is acting. Everything the routes write through `service` is stamped with this person, taken
  // from the session here on the server and never from the request.
  const actor: Actor = {
    userId: acting.id,
    // XYVOO staff working in the hotel as support are named as such in the hotel's own activity log.
    name: membership.supportUntil
      ? `XYVOO support (${acting.email ?? actorDisplayName(acting, membership.username)})`
      : actorDisplayName(acting, membership.username),
    department: departmentRole,
    staffLevel: membership.staffLevel,
    role: membership.role,
  };
  const attributed = await attributedService(service, tenant.id, actor);

  return {
    user: acting,
    tenant,
    service: attributed,
    role: membership.role as string,
    departmentRole,
    /** Every department they hold: their own first, then any it absorbs. Everything that decides access reads this. */
    departmentRoles,
    staffLevel: membership.staffLevel,
    actor,
  };
}

/**
 * A member who may do `action` (a void, refund, rate change...) without a HOD: owners, admins and HODs,
 * and staff only when the hotel hasn't made that action HOD-only for their department. Staff get a 403
 * that says a HOD has to do it, unless `approvalPin` is a HOD's own PIN (then it goes ahead and the log names the approver).
 * Pass `sections` to also require the section, as requireHotelApiSection does.
 */
export async function requireHotelApiCapability(slug: string, action: HodAction, sections?: HmsSectionKey[], approvalPin?: string, deniedMessage?: string) {
  const auth = sections ? await requireHotelApiSection(slug, sections, deniedMessage) : await requireHotelApiMember(slug);
  if ("error" in auth) return auth;
  const allowed = await canDoWithoutApproval(auth.service, {
    tenantId: auth.tenant.id,
    membershipRole: auth.role,
    staffLevel: auth.staffLevel,
    departmentRole: auth.departmentRole,
    departmentRoles: auth.departmentRoles,
    action,
  });
  if (!allowed) {
    // Not blocked for good: a head of department keys in their own PIN to approve it on the spot.
    if (approvalPin?.trim() && (await verifyPersonalApproval(auth.service, auth.tenant.id, approvalPin))) return auth;
    return {
      error: `${HOD_ACTION_LABELS[action].label} need your head of department. Ask them to do it or approve it with their PIN.` as const,
      status: 403 as const,
      requiresManagerApproval: true as const,
    };
  }
  return auth;
}

/** Who may use guest bills (folios), check-out and deposits: the front desk, reservations and Accounts. */
export const FOLIO_SECTIONS: HmsSectionKey[] = ["frontdesk", "reservations", "accounts"];

/**
 * A hotel member whose role reaches one of these sections, the same rule the screens use:
 * owners and full-access admins reach everything; department staff only their department's
 * sections. Without this, anyone in the hotel could call a route a screen hides from them.
 */
export async function requireHotelApiSection(
  slug: string,
  sections: HmsSectionKey[] = FOLIO_SECTIONS,
  deniedMessage = "Your role can't use guest bills. Ask a manager if you need to.",
) {
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return auth;
  if (!reachesAnySection({ membershipRole: auth.role, departmentRole: auth.departmentRole, departmentRoles: auth.departmentRoles }, sections)) {
    return { error: deniedMessage, status: 403 as const };
  }
  return auth;
}

/** The 403 a department gets when it asks for guest details its screens never show. */
export const GUEST_DETAILS_DENIED = "Your role can't see guest details. Ask a manager if you need to.";

/** The 403 for a front-desk action (check-in, room moves, waitlist...) from a department that isn't the desk. */
export const FRONT_DESK_ACTION_DENIED = "Only the front desk can do this. Ask a manager if you need to.";

/** Hotel-wide settings (the Settings screen): owners and full-access admins. */
export const SETTINGS_SECTIONS: HmsSectionKey[] = ["settings"];
export const SETTINGS_DENIED = "Only an owner or the general manager can change hotel settings.";

/** Stock: every Inventory screen. Anyone else in the hotel gets a 403, the same as when they open the screens. */
export const INVENTORY_SECTIONS: HmsSectionKey[] = [
  "inventory",
  "inventory-stock",
  "inventory-receiving",
  "inventory-requisitions",
  "inventory-transfers",
  "inventory-counts",
  "inventory-waste",
  "inventory-reports",
  "inventory-settings",
];
export const INVENTORY_DENIED = "Only the stores team can use Inventory. Ask a manager if you need to.";

/** Reading the list of stock items: Inventory, plus the menu screens that pick a dish's ingredients from it. */
export const STOCK_ITEM_READ_SECTIONS: HmsSectionKey[] = [...INVENTORY_SECTIONS, "restaurant-bar", "restaurant-bar-settings", "outlet"];

/** Buying: every Procurement screen. */
export const PROCUREMENT_SECTIONS: HmsSectionKey[] = [
  "procurement",
  "procurement-vendors",
  "procurement-requisitions",
  "procurement-orders",
  "procurement-receiving",
  "procurement-budgets",
  "procurement-reports",
  "procurement-settings",
];
export const PROCUREMENT_DENIED = "Only the purchasing team can use Procurement. Ask a manager if you need to.";

/** The spending limits that decide who approves an order: shown in Procurement's settings and in Accounts' settings. */
export const SPENDING_LIMIT_SECTIONS: HmsSectionKey[] = ["procurement-settings", "accounts-settings"];
export const SPENDING_LIMIT_DENIED = "Only purchasing or accounts can see or change spending limits.";
