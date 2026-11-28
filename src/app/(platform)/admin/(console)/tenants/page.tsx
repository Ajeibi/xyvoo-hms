import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Building2, PlusCircle, Search, ShoppingBag } from "lucide-react";
import { getPlatformStores, getPlatformTenants } from "@/lib/platform/tenants";
import { requireStaffPage, staffHasRole } from "@/lib/platform/staff";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Tenants",
};

const statusConfig: Record<string, { color: string; bg: string; dot: string }> = {
  active: { color: "text-emerald-600", bg: "bg-emerald-50", dot: "bg-emerald-500" },
  pending: { color: "text-amber-600", bg: "bg-amber-50", dot: "bg-amber-500" },
  pending_payment: { color: "text-amber-600", bg: "bg-amber-50", dot: "bg-amber-500" },
  past_due: { color: "text-red-500", bg: "bg-red-50", dot: "bg-red-500" },
  suspended: { color: "text-red-500", bg: "bg-red-50", dot: "bg-red-500" },
  cancelled: { color: "text-slate-400", bg: "bg-slate-100", dot: "bg-slate-400" },
};

function StatusPill({ status }: { status: string | null }) {
  const key = status || "pending";
  const sc = statusConfig[key] || statusConfig.pending;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs capitalize px-2.5 py-1 rounded-full font-medium ${sc.bg} ${sc.color}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${sc.dot}`} />
      {key.replace(/_/g, " ")}
    </span>
  );
}

const matches = (q: string, ...fields: (string | null | undefined)[]) => !q || fields.some((f) => f?.toLowerCase().includes(q));

export default async function TenantsPage({ searchParams }: { searchParams: Promise<{ product?: string; q?: string }> }) {
  const staff = await requireStaffPage();
  const { product: productParam, q: rawQ } = await searchParams;
  const product = productParam === "store" ? "store" : "hotel";
  const q = (rawQ ?? "").trim().toLowerCase();

  const [hotels, stores] = await Promise.all([getPlatformTenants(), getPlatformStores()]);
  const shownHotels = hotels.filter((t) => matches(q, t.hotel_name, t.slug, t.contact_email, t.contact_name, t.city));
  const shownStores = stores.filter((s) => matches(q, s.store_name, s.slug, s.owner_email, s.owner_name));

  const tabs = [
    { key: "hotel", label: "Hotels (HMS)", icon: Building2, count: hotels.length },
    { key: "store", label: "Stores", icon: ShoppingBag, count: stores.length },
  ] as const;

  return (
    <div className="px-4 py-6 sm:px-8 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Tenants</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {hotels.length} {hotels.length === 1 ? "hotel" : "hotels"} and {stores.length} {stores.length === 1 ? "store" : "stores"} on the platform
          </p>
        </div>
        {product === "hotel" && staffHasRole(staff, "onboarding") ? (
          <Link href="/admin/onboard" className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-all shadow-sm">
            <PlusCircle className="w-4 h-4" />
            Onboard Hotel
          </Link>
        ) : null}
      </div>

      <div className="mb-4 flex gap-1 rounded-xl border border-slate-200 bg-white p-1 sm:inline-flex" role="tablist" aria-label="Tenant type">
        {tabs.map(({ key, label, icon: Icon, count }) => (
          <Link
            key={key}
            role="tab"
            aria-selected={product === key}
            href={`/admin/tenants?product=${key}${q ? `&q=${encodeURIComponent(rawQ ?? "")}` : ""}`}
            className={cn(
              "flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors sm:flex-none",
              product === key ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
            {label}
            <span className={cn("rounded-full px-1.5 text-xs", product === key ? "bg-blue-100" : "bg-slate-100")}>{count}</span>
          </Link>
        ))}
      </div>

      <form className="mb-6" action="/admin/tenants">
        <input type="hidden" name="product" value={product} />
        <label className="relative block">
          <span className="sr-only">Search</span>
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
          <input
            type="search"
            name="q"
            defaultValue={rawQ ?? ""}
            placeholder={product === "hotel" ? "Search hotels, web addresses, emails…" : "Search stores, web addresses, owners…"}
            className="w-full pl-9 pr-4 py-2.5 bg-white border border-slate-200 rounded-lg text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 transition-all"
          />
        </label>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
        {product === "hotel" ? (
          shownHotels.length === 0 ? (
            <Empty icon={Building2} text={q ? "No hotels match that search" : "No hotels yet"} />
          ) : (
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60">
                  {["Hotel", "Contact", "Plan", "Rooms", "Location", "Status", ""].map((h) => (
                    <th key={h} className="text-left px-6 py-3 text-xs font-medium text-slate-500 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {shownHotels.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/60 transition-colors group">
                    <td className="px-6 py-3.5">
                      <Link href={`/admin/tenants/${t.id}`} className="flex items-center gap-3">
                        <span className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-sm bg-xyvoo-blue text-white">
                          {t.hotel_name?.charAt(0).toUpperCase()}
                        </span>
                        <span>
                          <span className="block text-sm font-medium text-slate-800 group-hover:text-blue-600 transition-colors">{t.hotel_name}</span>
                          <span className="block text-xs text-slate-400 font-mono">{t.slug}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-6 py-3.5">
                      <p className="text-sm text-slate-700">{t.contact_name || "—"}</p>
                      <p className="text-xs text-slate-500">{t.contact_email}</p>
                    </td>
                    <td className="px-6 py-3.5"><span className="text-xs capitalize text-slate-600 bg-slate-100 px-2 py-1 rounded font-medium">{t.plan || "—"}</span></td>
                    <td className="px-6 py-3.5 text-sm text-slate-500">{t.room_count || "—"}</td>
                    <td className="px-6 py-3.5 text-sm text-slate-500">{[t.city, t.country].filter(Boolean).join(", ") || "—"}</td>
                    <td className="px-6 py-3.5"><StatusPill status={t.status} /></td>
                    <td className="px-6 py-3.5">
                      <Link href={`/admin/tenants/${t.id}`} aria-label={`Open ${t.hotel_name}`} className="text-slate-300 hover:text-blue-600 transition-colors">
                        <ArrowRight className="w-4 h-4" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : shownStores.length === 0 ? (
          <Empty icon={ShoppingBag} text={q ? "No stores match that search" : "No stores yet"} />
        ) : (
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/60">
                {["Store", "Owner", "Plan", "Created", "Status", ""].map((h) => (
                  <th key={h} className="text-left px-6 py-3 text-xs font-medium text-slate-500 uppercase tracking-wider">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {shownStores.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/60 transition-colors group">
                  <td className="px-6 py-3.5">
                    <Link href={`/admin/tenants/${s.id}`} className="flex items-center gap-3">
                      <span className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-sm bg-emerald-600 text-white">
                        {s.store_name.charAt(0).toUpperCase()}
                      </span>
                      <span>
                        <span className="block text-sm font-medium text-slate-800 group-hover:text-blue-600 transition-colors">{s.store_name}</span>
                        <span className="block text-xs text-slate-400 font-mono">{s.slug}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-6 py-3.5">
                    <p className="text-sm text-slate-700">{s.owner_name || "—"}</p>
                    <p className="text-xs text-slate-500">{s.owner_email}</p>
                  </td>
                  <td className="px-6 py-3.5"><span className="text-xs capitalize text-slate-600 bg-slate-100 px-2 py-1 rounded font-medium">{s.plan || "—"}</span></td>
                  <td className="px-6 py-3.5 text-sm text-slate-500">{s.created_at ? new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}</td>
                  <td className="px-6 py-3.5"><StatusPill status={s.status} /></td>
                  <td className="px-6 py-3.5">
                    <Link href={`/admin/tenants/${s.id}`} aria-label={`Open ${s.store_name}`} className="text-slate-300 hover:text-blue-600 transition-colors">
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function Empty({ icon: Icon, text }: { icon: typeof Building2; text: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <Icon className="w-12 h-12 text-slate-200 mb-3" />
      <p className="text-slate-600 text-sm font-medium">{text}</p>
    </div>
  );
}
