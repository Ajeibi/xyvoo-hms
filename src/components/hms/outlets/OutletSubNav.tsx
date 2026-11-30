"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { OUTLET_PAGES, outletHomePath, type OutletTemplate } from "@/lib/hms/outlet-keys";

/**
 * Tab strip across a point of sale's pages, as Inventory has. The admin / GM sees the point of sale as one entry in
 * the sidebar, so this is how they reach its till, products and stock. A point of sale's own login already has these
 * pages in its sidebar, so it renders nothing for them.
 */
export function OutletSubNav({
  slug,
  outletId,
  template,
  show,
}: {
  slug: string;
  outletId: string;
  template: OutletTemplate;
  show: boolean;
}) {
  const pathname = usePathname();
  if (!show) return null;
  const base = outletHomePath(slug, outletId);
  const tabs = [
    { key: "home", label: "Dashboard", href: base },
    ...OUTLET_PAGES.filter((p) => p.built && p.templates.includes(template)).map((p) => ({ key: p.section, label: p.label, href: `${base}/${p.section}` })),
    { key: "settings", label: "Settings", href: `/hms/${slug}/settings/outlets` },
  ];

  return (
    <nav aria-label="Point of sale pages" className="-mx-3 flex gap-2 overflow-x-auto px-3 py-1 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
      {tabs.map((tab) => {
        const active = tab.key === "home" ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              active
                ? "border-teal-600 bg-teal-50 text-teal-900"
                : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
