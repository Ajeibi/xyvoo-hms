import { cache } from "react";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { resolveEffectiveUser } from "@/lib/hms/active-person";
import { effectiveDepartmentRole, readHotelMembership } from "@/lib/hms/membership-role";
import { loadDepartmentMerges } from "@/lib/hms/department-merges-store";
import { effectiveDepartments, navForDepartments, sectionsForDepartments } from "@/lib/hms/department-merges";
import {
  getAdminAllowedSections,
  getAdminNavItems,
  getDepartmentScopeDefinition,
  hasFullHotelAccess,
  isAdminLikeRole,
  type HmsNavItem,
  type HmsSectionKey,
} from "@/lib/hms/department-access";
import { loadOutlets, outletInfos } from "@/lib/hms/outlets";
import { getUserHotelDashboardPath } from "@/lib/auth/redirects";
import { isOutletKey, outletIdFromKey, type OutletInfo } from "@/lib/hms/outlet-keys";

export type HmsAccessContext = {
  userId: string | null;
  role: string | null;
  /** The person's own department (display, home page). */
  departmentRole: string | null;
  /** Every department they hold: their own first, then any their own absorbs (hotel setting). Empty without one. */
  departmentRoles: string[];
  isOwnerOrAdmin: boolean;
  canAccessAllDepartments: boolean;
  roleLabel: string;
  currentUserName: string;
  hotelDisplayName: string;
  logoUrl: string | null;
  homePath: string;
  settingsPath: string;
  navItems: HmsNavItem[];
  allowedSections: HmsSectionKey[];
  /** HOD or staff within the department; absent for someone who isn't a member. */
  staffLevel?: "hod" | "staff";
  status?: "active" | "suspended";
  mustChangePassword?: boolean;
  /** The screen is locked: only the lock screen shows until someone enters a PIN. */
  locked?: boolean;
  /** Someone other than the signed-in login is at the keys (switched in by PIN). */
  switched?: boolean;
  sessionUserId?: string;
  hasPin?: boolean;
  /** A XYVOO staff member is in this hotel as support until this time (ISO). */
  supportUntil?: string | null;
  /** The points of sale among departmentRoles (name, template, status), for labels and the outlet pages. */
  outlets?: OutletInfo[];
  /** Signed in, but with no membership at this hotel: every page sends them to homePath. */
  notMember?: boolean;
};

export async function getHotelRoleAccess(slug: string) {
  const access = await getHmsAccessContext(slug);
  return {
    userId: access.userId,
    role: access.role,
    departmentRole: access.departmentRole,
    departmentRoles: access.departmentRoles,
    staffLevel: access.staffLevel ?? ("hod" as "hod" | "staff"),
    isOwnerOrAdmin: access.isOwnerOrAdmin,
    canAccessAllDepartments: access.canAccessAllDepartments,
    currentUserName: access.currentUserName,
    roleLabel: access.roleLabel,
    homePath: access.homePath,
    settingsPath: access.settingsPath,
  };
}

/** Cached per server render: the layout, its metadata, HMSLayout and the page all ask for this. */
export const getHmsAccessContext = cache(async (slug: string): Promise<HmsAccessContext> => {
  const user = await getSessionUser();

  if (!user) {
    return {
      userId: null,
      role: null,
      departmentRole: null,
      departmentRoles: [],
      isOwnerOrAdmin: false,
      canAccessAllDepartments: false,
      roleLabel: "Guest",
      currentUserName: "Guest",
      hotelDisplayName: slug,
      logoUrl: null,
      homePath: `/auth/login?from=${encodeURIComponent(`/hms/${slug}/dashboard`)}`,
      settingsPath: `/auth/login?from=${encodeURIComponent(`/hms/${slug}/dashboard`)}`,
      navItems: [],
      allowedSections: [],
    };
  }

  const tenant = await getHotelTenantBySlug(slug);
  const metadataDepartmentRole =
    typeof user.user_metadata?.department_role === "string"
      ? user.user_metadata.department_role
      : null;
  const fullNameFromMetadata =
    typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";

  if (!tenant) {
    return {
      userId: user.id,
      role: null,
      departmentRole: metadataDepartmentRole,
      departmentRoles: [],
      isOwnerOrAdmin: false,
      canAccessAllDepartments: false,
      roleLabel: metadataDepartmentRole || "Hotel User",
      currentUserName: fullNameFromMetadata || user.email || "Hotel User",
      hotelDisplayName: slug,
      logoUrl: null,
      homePath: "/register",
      settingsPath: "/register",
      navItems: [],
      allowedSections: [],
    };
  }

  const service = createServerSupabaseClient();
  // On a shared screen the person whose PIN is active is who the screens are for.
  const effective = await resolveEffectiveUser(tenant.id, user.id);
  const actingId = effective.locked ? user.id : effective.userId;
  const [membership, { data: profile }] = await Promise.all([
    readHotelMembership(service, tenant.id, actingId),
    service
      .schema("hotel")
      .from("profiles")
      .select("contact_name")
      .eq("tenant_id", tenant.id)
      .eq("user_id", actingId)
      .maybeSingle(),
  ]);

  // No membership here (or support time is up): nothing of this hotel is open to them, not even its alerts.
  // They go to their own hotel instead. Without this, a login's own department_role metadata opened that
  // department at any hotel, and everyone else fell through to this hotel's notifications page.
  if (!membership) {
    const ownHome = await getUserHotelDashboardPath(user.id).catch(() => null);
    return {
      userId: user.id,
      role: null,
      departmentRole: null,
      departmentRoles: [],
      isOwnerOrAdmin: false,
      canAccessAllDepartments: false,
      roleLabel: "No access",
      currentUserName: fullNameFromMetadata || user.email || "Hotel User",
      hotelDisplayName: slug,
      logoUrl: null,
      homePath: ownHome || "/register",
      settingsPath: ownHome || "/register",
      navItems: [],
      allowedSections: [],
      notMember: true,
    };
  }

  const role = membership?.role || null;
  const standing = {
    locked: effective.locked,
    switched: effective.switched,
    sessionUserId: user.id,
    hasPin: membership?.hasPin ?? false,
    staffLevel: membership?.staffLevel ?? ("hod" as "hod" | "staff"),
    status: membership?.status ?? ("active" as const),
    mustChangePassword: membership?.mustChangePassword ?? false,
    supportUntil: membership?.supportUntil ?? null,
  };
  // The department role at this hotel (one login can hold a different one at each hotel in a group).
  const departmentRole = effectiveDepartmentRole(membership, effective.switched ? null : user.user_metadata);
  const isOwnerOrAdmin = isAdminLikeRole(role);
  const canAccessAllDepartments = hasFullHotelAccess(role, departmentRole);
  // Computed here on the server from the membership and the hotel's setting, never from the request.
  const mergedRoles = canAccessAllDepartments ? [] : effectiveDepartments(departmentRole, await loadDepartmentMerges(tenant.id));
  // Points of sale among them: a staff login loses a paused one (its HOD keeps it, read only), and one that no
  // longer exists is dropped for everyone.
  const outletRows = mergedRoles.some(isOutletKey) ? outletInfos(await loadOutlets(tenant.id)) : [];
  const usableOutlet = (d: string) => {
    if (!isOutletKey(d)) return true;
    const row = outletRows.find((o) => o.id === outletIdFromKey(d));
    return Boolean(row) && (row!.status === "active" || standing.staffLevel === "hod");
  };
  const departmentRoles = mergedRoles.filter(usableOutlet);
  const heldOutlets = outletRows.filter((o) => departmentRoles.some((d) => outletIdFromKey(d) === o.id));
  const hotelDisplayName = tenant.display_name?.trim() || tenant.name?.trim() || slug;
  const currentUserName =
    profile?.contact_name?.trim() || (effective.switched ? effective.name : fullNameFromMetadata) || (effective.switched ? null : user.email) || hotelDisplayName;

  if (canAccessAllDepartments) {
    return {
      userId: actingId,
      role,
      departmentRole,
      departmentRoles,
      isOwnerOrAdmin,
      canAccessAllDepartments,
      ...standing,
      roleLabel: role === "owner" ? "Super Admin" : "General Manager",
      currentUserName,
      hotelDisplayName,
      logoUrl: tenant.logo_url || null,
      homePath: `/hms/${slug}/dashboard`,
      settingsPath: `/hms/${slug}/settings`,
      navItems: getAdminNavItems(slug, outletInfos(await loadOutlets(tenant.id))),
      allowedSections: getAdminAllowedSections(),
    };
  }

  // A staff login of a paused (or removed) point of sale falls through to the notifications-only result below.
  const departmentScope = departmentRole && usableOutlet(departmentRole) ? getDepartmentScopeDefinition(departmentRole, outletRows) : null;

  if (departmentScope) {
    // A person's own department plus whatever it absorbs; the menu and the allowed sections cover all of them.
    const sections = sectionsForDepartments(departmentRoles, outletRows);
    return {
      userId: actingId,
      role,
      departmentRole,
      departmentRoles,
      isOwnerOrAdmin,
      canAccessAllDepartments,
      ...standing,
      roleLabel: departmentScope.roleLabel,
      outlets: heldOutlets,
      currentUserName,
      hotelDisplayName,
      logoUrl: tenant.logo_url || null,
      homePath: departmentScope.homePath(slug),
      settingsPath: departmentScope.settingsPath(slug),
      // A head of department also manages their own team's logins.
      navItems: [
        ...navForDepartments(slug, departmentRoles, outletRows),
        ...[
          { key: "my-work", icon: "clipboardCheck" as const, label: "My work", path: `/hms/${slug}/my-work` },
          ...(standing.staffLevel === "hod"
            ? [
                { key: "department-report", icon: "revenue" as const, label: "Daily report", path: `/hms/${slug}/department-report` },
                { key: "approvals", icon: "accounts" as const, label: "Sent for approval", path: `/hms/${slug}/approvals` },
                { key: "team", icon: "hr" as const, label: "My team", path: `/hms/${slug}/team` },
                { key: "shifts", icon: "hr" as const, label: "Shifts", path: `/hms/${slug}/shifts` },
                { key: "activity", icon: "clipboardCheck" as const, label: "Activity", path: `/hms/${slug}/activity` },
              ]
            : []),
        ].map((item) => (departmentRoles.length > 1 ? { ...item, group: "General" } : item)),
      ],
      allowedSections:
        standing.staffLevel === "hod"
          ? [...sections, "my-work" as const, "team" as const, "activity" as const]
          : [...sections, "my-work" as const],
    };
  }

  return {
    userId: actingId,
    role,
    departmentRole,
    departmentRoles,
    isOwnerOrAdmin,
    canAccessAllDepartments,
    ...standing,
    roleLabel: isOutletKey(departmentRole) ? "Point of sale (paused)" : "Department User",
    currentUserName,
    hotelDisplayName,
    logoUrl: tenant.logo_url || null,
    homePath: `/hms/${slug}/notifications`,
    settingsPath: `/hms/${slug}/notifications`,
    navItems: [],
    allowedSections: ["notifications"],
  };
});

export function hasSectionAccess(access: HmsAccessContext, requiredSection: HmsSectionKey) {
  return access.allowedSections.includes(requiredSection);
}
