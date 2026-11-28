import { createServerSupabaseClient } from "@/lib/supabase/server";
import { writePlatformAudit, type PlatformStaff } from "@/lib/platform/staff";

/*
 * Staff actions on a whole tenant: support access ("impersonation") and deletion.
 *
 * Support access gives the staff member a temporary admin membership in the hotel or store, with
 * support_until set. Every existing access check (pages and APIs, HMS and store) then works as is,
 * everything they do is stamped with their own login, and the membership stops counting the moment
 * support_until passes (see readHotelMembership and getStoreAccessContext).
 */

export const SUPPORT_MINUTES = 60;

export type TenantProduct = "hotel" | "store";

type TenantRow = { id: string; product: string; subdomain: string | null; name: string | null; display_name: string | null };

const service = () => createServerSupabaseClient();

async function loadTenant(tenantId: string): Promise<TenantRow | null> {
  const { data } = await service().from("tenants").select("id, product, subdomain, name, display_name").eq("id", tenantId).maybeSingle();
  return (data as TenantRow | null) ?? null;
}

function tenantName(t: TenantRow) {
  return t.display_name?.trim() || t.name?.trim() || t.subdomain || t.id;
}

function tenantSlug(t: TenantRow) {
  return t.subdomain || t.name || t.id;
}

function membershipsTable(product: TenantProduct) {
  return service().schema(product === "hotel" ? "hotel" : "store").from("memberships");
}

/** Removes every support membership that has run out, and closes its session record. */
export async function sweepExpiredSupport() {
  const now = new Date().toISOString();
  await Promise.all([
    membershipsTable("hotel").delete().not("support_until", "is", null).lte("support_until", now),
    membershipsTable("store").delete().not("support_until", "is", null).lte("support_until", now),
    service().from("platform_support_sessions").update({ ended_at: now, ended_reason: "expired" }).is("ended_at", null).lte("expires_at", now),
  ]);
}

/** Ends every support session this staff member has open, wherever it is. */
export async function endSupport(staff: PlatformStaff, reason: "ended" | "tenant_deleted" = "ended") {
  const now = new Date().toISOString();
  const { data: open } = await service()
    .from("platform_support_sessions")
    .select("id, tenant_id, tenant_name, product")
    .eq("staff_user_id", staff.userId)
    .is("ended_at", null);

  await Promise.all([
    membershipsTable("hotel").delete().eq("user_id", staff.userId).not("support_until", "is", null),
    membershipsTable("store").delete().eq("user_id", staff.userId).not("support_until", "is", null),
    service().from("platform_support_sessions").update({ ended_at: now, ended_reason: reason }).eq("staff_user_id", staff.userId).is("ended_at", null),
  ]);

  for (const s of open ?? []) {
    await writePlatformAudit({ actor: staff, action: "support_ended", tenantId: s.tenant_id, entityType: "tenant", entityId: s.tenant_id, after: { tenant: s.tenant_name, product: s.product } });
  }
  return (open ?? []).length;
}

export type StartSupportResult = { ok: true; redirectTo: string } | { ok: false; status: number; error: string };

/** Opens a hotel or store as support for SUPPORT_MINUTES, ending any other session this staff member has. */
export async function startSupport(staff: PlatformStaff, tenantId: string, reason: string, ip: string | null): Promise<StartSupportResult> {
  const tenant = await loadTenant(tenantId);
  if (!tenant || (tenant.product !== "hotel" && tenant.product !== "store")) return { ok: false, status: 404, error: "Tenant not found." };
  const product = tenant.product as TenantProduct;

  // A staff login must never be a real member of a tenant: support access is always temporary.
  const { data: existing } = await membershipsTable(product).select("support_until").eq("tenant_id", tenant.id).eq("user_id", staff.userId).maybeSingle();
  if (existing && !existing.support_until) {
    return { ok: false, status: 409, error: "Your staff login is a real member of this tenant. Remove that membership first." };
  }

  await sweepExpiredSupport();
  await endSupport(staff);

  const startedAt = new Date();
  const until = new Date(startedAt.getTime() + SUPPORT_MINUTES * 60_000).toISOString();

  const row =
    product === "hotel"
      ? { tenant_id: tenant.id, user_id: staff.userId, role: "admin", status: "active", staff_level: "hod", must_change_password: false, created_by: staff.userId, support_until: until }
      : { tenant_id: tenant.id, user_id: staff.userId, role: "admin", support_until: until };
  const { error } = await membershipsTable(product).insert(row);
  if (error) {
    const missing = /support_until/i.test(error.message);
    return {
      ok: false,
      status: 500,
      error: missing ? "Support access needs migration 20261222100000_platform_support_access.sql. Run it first." : `Could not open support access: ${error.message}`,
    };
  }

  const name = tenantName(tenant);
  await service().from("platform_support_sessions").insert({
    staff_user_id: staff.userId,
    staff_email: staff.email,
    tenant_id: tenant.id,
    tenant_name: name,
    product,
    reason,
    started_at: startedAt.toISOString(),
    expires_at: until,
  });
  await writePlatformAudit({
    actor: staff,
    action: "support_started",
    tenantId: tenant.id,
    entityType: "tenant",
    entityId: tenant.id,
    after: { tenant: name, product, reason, until },
    ip,
  });

  const slug = tenantSlug(tenant);
  return { ok: true, redirectTo: product === "hotel" ? `/hms/${slug}/dashboard` : `/storefront/${slug}/dashboard` };
}

export type DeleteTenantResult =
  | { ok: true; name: string; product: TenantProduct; deletedLogins: number }
  | { ok: false; status: number; error: string };

/**
 * Deletes a hotel or store and everything in it (every tenant table cascades from public.tenants).
 * Its people's logins are deleted too, unless a login still belongs to another hotel, store or
 * hotel group, or is XYVOO staff. `confirm` must be the tenant's web address, typed by the staff member.
 */
export async function deleteTenant(staff: PlatformStaff, tenantId: string, confirm: string, ip: string | null): Promise<DeleteTenantResult> {
  const tenant = await loadTenant(tenantId);
  if (!tenant || (tenant.product !== "hotel" && tenant.product !== "store")) return { ok: false, status: 404, error: "Tenant not found." };
  const product = tenant.product as TenantProduct;
  const slug = tenantSlug(tenant);
  if (confirm.trim().toLowerCase() !== slug.toLowerCase()) {
    return { ok: false, status: 400, error: `Type ${slug} exactly to confirm.` };
  }

  const name = tenantName(tenant);
  const { data: members } = await membershipsTable(product).select("user_id, role, support_until").eq("tenant_id", tenant.id);
  const peopleIds = [...new Set((members ?? []).filter((m) => !m.support_until).map((m) => m.user_id as string))];

  // Close any support session open on it before it goes.
  await service()
    .from("platform_support_sessions")
    .update({ ended_at: new Date().toISOString(), ended_reason: "tenant_deleted" })
    .eq("tenant_id", tenant.id)
    .is("ended_at", null);

  const { error } = await service().from("tenants").delete().eq("id", tenant.id);
  if (error) return { ok: false, status: 500, error: `Could not delete ${name}: ${error.message}` };

  let deletedLogins = 0;
  for (const userId of peopleIds) {
    const [hotelLeft, storeLeft, groupLeft, staffRow] = await Promise.all([
      service().schema("hotel").from("memberships").select("tenant_id", { count: "exact", head: true }).eq("user_id", userId),
      service().schema("store").from("memberships").select("tenant_id", { count: "exact", head: true }).eq("user_id", userId),
      service().schema("hotel").from("hotel_group_members").select("group_id", { count: "exact", head: true }).eq("user_id", userId),
      service().from("platform_staff").select("user_id").eq("user_id", userId).maybeSingle(),
    ]);
    const stillUsed = (hotelLeft.count ?? 0) > 0 || (storeLeft.count ?? 0) > 0 || (groupLeft.count ?? 0) > 0 || Boolean(staffRow.data);
    // A count that failed (e.g. a table missing) keeps the login: never delete on doubt.
    if (stillUsed || hotelLeft.error || storeLeft.error) continue;
    const { error: deleteError } = await service().auth.admin.deleteUser(userId);
    if (!deleteError) deletedLogins += 1;
  }

  await writePlatformAudit({
    actor: staff,
    action: "tenant_deleted",
    entityType: "tenant",
    entityId: tenant.id,
    before: { name, slug, product, people: peopleIds.length },
    after: { deleted_logins: deletedLogins },
    ip,
  });

  return { ok: true, name, product, deletedLogins };
}
