import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle, ArrowRight, Building2, CheckCircle2, Clock, PlusCircle, ShoppingBag } from "lucide-react";
import { getPlatformStores, getPlatformTenants } from "@/lib/platform/tenants";
import { sweepExpiredSupport } from "@/lib/platform/tenant-admin";
import { requireStaffPage, staffHasRole } from "@/lib/platform/staff";

export const metadata: Metadata = {
  title: "Overview",
};

const statusConfig: Record<string, { color: string; bg: string; dot: string }> = {
  active: { color: "text-emerald-600", bg: "bg-emerald-50", dot: "bg-emerald-500" },
  pending: { color: "text-amber-600", bg: "bg-amber-50", dot: "bg-amber-500" },
  suspended: { color: "text-red-500", bg: "bg-red-50", dot: "bg-red-500" },
  cancelled: { color: "text-slate-400", bg: "bg-slate-100", dot: "bg-slate-400" },
};

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const staff = await requireStaffPage();
  const { notice } = await searchParams;
  const canOnboard = staffHasRole(staff, "onboarding");
  // Tidy up support access that has run out, so no stale helper logins linger in a tenant's team list.
  await sweepExpiredSupport().catch(() => {});
  const [tenants, stores] = await Promise.all([getPlatformTenants(), getPlatformStores()]);
  const stats = {
    hotels: tenants.length,
    hotelsActive: tenants.filter((t) => t.status === "active").length,
    stores: stores.length,
    storesPaid: stores.filter((s) => s.plan === "standard" || s.plan === "enterprise").length,
  };

  return (
      <div className="px-4 py-6 sm:px-8 sm:py-8">
        {notice === "forbidden" ? (
          <div role="alert" className="mb-6 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            Your staff role can&apos;t open that page. Ask an owner if you need access.
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Platform Overview</h1>
            <p className="text-sm text-slate-500 mt-0.5">Monitor all tenants and platform health</p>
          </div>
          {canOnboard ? (
            <Link href="/admin/onboard" className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-all shadow-sm">
              <PlusCircle className="w-4 h-4" />
              Onboard Hotel
            </Link>
          ) : null}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          {[
            { label: "Hotels (HMS)", value: stats.hotels, icon: Building2, color: "text-blue-600", bg: "bg-blue-50", href: "/admin/tenants?product=hotel" },
            { label: "Hotels on trial", value: stats.hotelsActive, icon: Clock, color: "text-amber-600", bg: "bg-amber-50", href: "/admin/tenants?product=hotel" },
            { label: "Stores", value: stats.stores, icon: ShoppingBag, color: "text-emerald-600", bg: "bg-emerald-50", href: "/admin/tenants?product=store" },
            { label: "Stores on a paid plan", value: stats.storesPaid, icon: CheckCircle2, color: "text-emerald-600", bg: "bg-emerald-50", href: "/admin/tenants?product=store" },
          ].map(({ label, value, icon: Icon, color, bg, href }) => (
            <Link key={label} href={href} className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm transition-colors hover:border-blue-200">
              <div className={`w-9 h-9 ${bg} rounded-lg flex items-center justify-center mb-3`}>
                <Icon className={`w-4 h-4 ${color}`} />
              </div>
              <p className="text-2xl font-bold text-slate-900">{value}</p>
              <p className="text-sm text-slate-500 mt-0.5">{label}</p>
            </Link>
          ))}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
          <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-800">Recent hotels</h2>
            <Link href="/admin/tenants?product=hotel" className="text-blue-600 text-xs flex items-center gap-1 hover:gap-2 transition-all">View all <ArrowRight className="w-3 h-3" /></Link>
          </div>
          {tenants.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20">
              <Building2 className="w-12 h-12 text-slate-200 mb-3" />
              <p className="text-slate-600 text-sm font-medium">No hotels yet</p>
            </div>
          ) : (
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60">
                  {["Hotel", "Slug", "Plan", "Rooms", "Status"].map((h) => (
                    <th key={h} className="text-left px-6 py-3 text-xs font-medium text-slate-500 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {tenants.slice(0, 5).map((t) => {
                  const sc = statusConfig[t.status] || statusConfig.pending;
                  return (
                    <tr key={t.id} className="hover:bg-slate-50/60 transition-colors group">
                      <td className="px-6 py-3.5">
                        <Link href={`/admin/tenants/${t.id}`} className="text-sm font-medium text-slate-800 group-hover:text-blue-600 transition-colors">{t.hotel_name}</Link>
                        <p className="text-xs text-slate-500 mt-0.5">{[t.city, t.country].filter(Boolean).join(", ")}</p>
                      </td>
                      <td className="px-6 py-3.5 text-sm text-slate-500 font-mono">{t.slug}</td>
                      <td className="px-6 py-3.5"><span className="text-xs capitalize text-slate-600 bg-slate-100 px-2 py-1 rounded font-medium">{t.plan || "—"}</span></td>
                      <td className="px-6 py-3.5 text-sm text-slate-500">{t.room_count || "—"}</td>
                      <td className="px-6 py-3.5">
                        <span className={`inline-flex items-center gap-1.5 text-xs capitalize px-2.5 py-1 rounded-full font-medium ${sc.bg} ${sc.color}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${sc.dot}`} />
                          {t.status || "pending"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="mt-6 bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
          <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-800">Recent stores</h2>
            <Link href="/admin/tenants?product=store" className="text-blue-600 text-xs flex items-center gap-1 hover:gap-2 transition-all">View all <ArrowRight className="w-3 h-3" /></Link>
          </div>
          {stores.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16">
              <ShoppingBag className="w-12 h-12 text-slate-200 mb-3" />
              <p className="text-slate-600 text-sm font-medium">No stores yet</p>
            </div>
          ) : (
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60">
                  {["Store", "Owner", "Plan", "Status"].map((h) => (
                    <th key={h} className="text-left px-6 py-3 text-xs font-medium text-slate-500 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {stores.slice(0, 5).map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/60 transition-colors group">
                    <td className="px-6 py-3.5">
                      <Link href={`/admin/tenants/${s.id}`} className="text-sm font-medium text-slate-800 group-hover:text-blue-600 transition-colors">{s.store_name}</Link>
                      <p className="text-xs text-slate-500 mt-0.5 font-mono">{s.slug}</p>
                    </td>
                    <td className="px-6 py-3.5 text-sm text-slate-500">{s.owner_email || "—"}</td>
                    <td className="px-6 py-3.5"><span className="text-xs capitalize text-slate-600 bg-slate-100 px-2 py-1 rounded font-medium">{s.plan || "—"}</span></td>
                    <td className="px-6 py-3.5 text-sm capitalize text-slate-500">{s.status?.replace(/_/g, " ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
  );
}
