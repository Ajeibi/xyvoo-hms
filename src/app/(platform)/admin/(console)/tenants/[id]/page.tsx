import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Building2, ShoppingBag } from "lucide-react";
import { getPlatformStoreById, getPlatformTenantById } from "@/lib/platform/tenants";
import { requireStaffPage, staffHasRole } from "@/lib/platform/staff";
import { storefrontHost } from "@/lib/store/subdomain";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import TenantActions from "./TenantActions";

async function loadTenant(id: string) {
  const hotel = await getPlatformTenantById(id);
  if (hotel) {
    return {
      product: "hotel" as const,
      id: hotel.id,
      name: hotel.hotel_name,
      slug: hotel.slug,
      rows: [
        { label: "Contact name", value: hotel.contact_name },
        { label: "Contact email", value: hotel.contact_email },
        { label: "Plan", value: hotel.plan },
        { label: "Rooms", value: hotel.room_count ? String(hotel.room_count) : null },
        { label: "City", value: hotel.city },
        { label: "Country", value: hotel.country },
      ],
    };
  }
  const store = await getPlatformStoreById(id);
  if (store) {
    return {
      product: "store" as const,
      id: store.id,
      name: store.store_name,
      slug: store.slug,
      rows: [
        { label: "Owner", value: store.owner_name },
        { label: "Owner email", value: store.owner_email },
        { label: "Plan", value: store.plan },
        { label: "Status", value: store.status?.replace(/_/g, " ") ?? null },
        { label: "Created", value: store.created_at ? new Date(store.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : null },
      ],
    };
  }
  return null;
}

type SupportSession = { id: string; staff_email: string; reason: string; started_at: string; ended_at: string | null; ended_reason: string | null };

async function recentSupport(tenantId: string): Promise<SupportSession[]> {
  const { data, error } = await createServerSupabaseClient()
    .from("platform_support_sessions")
    .select("id, staff_email, reason, started_at, ended_at, ended_reason")
    .eq("tenant_id", tenantId)
    .order("started_at", { ascending: false })
    .limit(10);
  return error ? [] : ((data ?? []) as SupportSession[]);
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireStaffPage();
  const { id } = await params;
  const tenant = await loadTenant(id);
  return { title: tenant ? `${tenant.name} · Tenant` : "Tenant" };
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });

export default async function TenantDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaffPage();
  const { id } = await params;
  const tenant = await loadTenant(id);

  if (!tenant) {
    return (
      <div className="flex flex-col items-center justify-center h-full py-24">
        <Building2 className="w-12 h-12 text-slate-200 mb-3" />
        <p className="text-slate-600 font-medium">Tenant not found</p>
        <Link href="/admin/tenants" className="text-blue-600 text-sm mt-2 hover:underline">← Back to tenants</Link>
      </div>
    );
  }

  const sessions = await recentSupport(tenant.id);
  const Icon = tenant.product === "hotel" ? Building2 : ShoppingBag;

  return (
    <div className="px-4 py-6 sm:px-8 sm:py-8 max-w-3xl mx-auto">
      <div className="flex items-start gap-3 mb-6">
        <Link href={`/admin/tenants?product=${tenant.product}`} aria-label="Back to tenants" className="mt-2 text-slate-400 hover:text-slate-700 transition-colors">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div className={`w-10 h-10 rounded-xl flex shrink-0 items-center justify-center text-sm font-bold shadow-sm text-white ${tenant.product === "hotel" ? "bg-xyvoo-blue" : "bg-emerald-600"}`}>
          {tenant.name.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-slate-900">{tenant.name}</h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
              <Icon className="h-3 w-3" aria-hidden /> {tenant.product === "hotel" ? "Hotel · HMS" : "Store"}
            </span>
            <span className="font-mono">{storefrontHost(tenant.slug)}</span>
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:grid-cols-2">
        {tenant.rows.map((r) => (
          <div key={r.label}>
            <dt className="text-xs font-medium text-slate-500">{r.label}</dt>
            <dd className="mt-1 text-sm text-slate-800">{r.value || "—"}</dd>
          </div>
        ))}
      </dl>

      <TenantActions
        tenantId={tenant.id}
        name={tenant.name}
        slug={tenant.slug}
        product={tenant.product}
        canSupport={staffHasRole(staff, "admin")}
        canDelete={staffHasRole(staff, "owner")}
      />

      <section className="mt-8">
        <h2 className="text-sm font-semibold text-slate-800">Support access history</h2>
        {sessions.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No XYVOO staff have opened this {tenant.product === "hotel" ? "hotel" : "store"} as support.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {sessions.map((s) => (
              <li key={s.id} className="px-4 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-x-2 text-slate-800">
                  <span className="font-medium">{s.staff_email}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500">{when(s.started_at)}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.ended_at ? "bg-slate-100 text-slate-600" : "bg-amber-100 text-amber-800"}`}>
                    {s.ended_at ? (s.ended_reason === "expired" ? "Expired" : "Ended") : "Open"}
                  </span>
                </p>
                <p className="mt-0.5 text-slate-600">{s.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
