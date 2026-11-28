import { createServerSupabaseClient } from "@/lib/supabase/server";
import type {
  HotelProfileDirectoryRow,
  HotelRegistrationSessionRow,
  HotelTenantListRow,
  PlatformTenant,
} from "@/types";

export type { PlatformTenant };

export async function getPlatformTenants(): Promise<PlatformTenant[]> {
  const supabase = createServerSupabaseClient();
  const { data: tenantRows, error: tenantError } = await supabase
    .from("tenants")
    .select("id, subdomain, name, display_name")
    .eq("product", "hotel")
    .order("created_at", { ascending: false });

  if (tenantError || !tenantRows?.length) return [];

  const tenants = tenantRows as HotelTenantListRow[];
  const tenantIds = tenants.map((t) => t.id);

  const [{ data: profileRows }, { data: sessionRows }] = await Promise.all([
    supabase
      .schema("hotel")
      .from("profiles")
      .select("tenant_id, contact_name, city, country, room_count, trial_ends_at")
      .in("tenant_id", tenantIds),
    supabase
      .schema("hotel")
      .from("registration_sessions")
      .select("tenant_id, contact_email, metadata, created_at")
      .in("tenant_id", tenantIds)
      .order("created_at", { ascending: false }),
  ]);

  const profileByTenant = new Map<string, HotelProfileDirectoryRow>();
  for (const p of ((profileRows || []) as HotelProfileDirectoryRow[])) {
    if (!profileByTenant.has(p.tenant_id)) profileByTenant.set(p.tenant_id, p);
  }

  const sessionByTenant = new Map<string, HotelRegistrationSessionRow>();
  for (const s of ((sessionRows || []) as HotelRegistrationSessionRow[])) {
    if (!sessionByTenant.has(s.tenant_id)) sessionByTenant.set(s.tenant_id, s);
  }

  return tenants.map((tenant) => {
    const profile = profileByTenant.get(tenant.id);
    const session = sessionByTenant.get(tenant.id);
    const activeTrial = Boolean(profile?.trial_ends_at && new Date(profile.trial_ends_at) > new Date());

    return {
      id: tenant.id,
      hotel_name: tenant.display_name || tenant.name || "Unnamed Hotel",
      slug: tenant.subdomain || tenant.name || tenant.id,
      status: activeTrial ? "active" : "pending",
      plan: session?.metadata?.billing_plan || null,
      room_count: profile?.room_count || null,
      city: profile?.city || null,
      country: profile?.country || null,
      contact_name: profile?.contact_name || null,
      contact_email: session?.contact_email || null,
      brand_primary_color: null,
    };
  });
}

export async function getPlatformTenantById(id: string): Promise<PlatformTenant | null> {
  const tenants = await getPlatformTenants();
  return tenants.find((t) => t.id === id) || null;
}

export type PlatformStore = {
  id: string;
  store_name: string;
  slug: string;
  plan: string | null;
  status: string | null;
  owner_name: string | null;
  owner_email: string | null;
  created_at: string | null;
};

/** Every storefront tenant, newest first, with its plan and owner. */
export async function getPlatformStores(): Promise<PlatformStore[]> {
  const supabase = createServerSupabaseClient();
  const { data: tenantRows, error } = await supabase
    .from("tenants")
    .select("id, subdomain, name, display_name, created_at")
    .eq("product", "store")
    .order("created_at", { ascending: false });
  if (error || !tenantRows?.length) return [];

  const ids = tenantRows.map((t) => t.id as string);
  const [{ data: subs }, { data: owners }] = await Promise.all([
    supabase.schema("store").from("subscriptions").select("tenant_id, plan, status").in("tenant_id", ids),
    supabase.schema("store").from("memberships").select("tenant_id, user_id").eq("role", "owner").in("tenant_id", ids),
  ]);
  const subByTenant = new Map((subs ?? []).map((s) => [s.tenant_id as string, s as { plan: string | null; status: string | null }]));
  const ownerByTenant = new Map<string, string>();
  for (const o of owners ?? []) if (!ownerByTenant.has(o.tenant_id as string)) ownerByTenant.set(o.tenant_id as string, o.user_id as string);

  // The owner's name and email live on their login.
  const ownerIds = [...new Set(ownerByTenant.values())];
  const people = new Map<string, { name: string | null; email: string | null }>();
  await Promise.all(
    ownerIds.map(async (userId) => {
      const { data } = await supabase.auth.admin.getUserById(userId);
      const meta = data.user?.user_metadata as Record<string, unknown> | undefined;
      people.set(userId, { name: typeof meta?.full_name === "string" ? meta.full_name : null, email: data.user?.email ?? null });
    }),
  );

  return tenantRows.map((t) => {
    const sub = subByTenant.get(t.id as string);
    const owner = people.get(ownerByTenant.get(t.id as string) ?? "");
    return {
      id: t.id as string,
      store_name: (t.display_name as string | null)?.trim() || (t.name as string | null) || "Unnamed store",
      slug: (t.subdomain as string | null) || (t.name as string | null) || (t.id as string),
      plan: sub?.plan ?? null,
      status: sub?.status ?? null,
      owner_name: owner?.name ?? null,
      owner_email: owner?.email ?? null,
      created_at: (t.created_at as string | null) ?? null,
    };
  });
}

export async function getPlatformStoreById(id: string): Promise<PlatformStore | null> {
  const stores = await getPlatformStores();
  return stores.find((s) => s.id === id) || null;
}
