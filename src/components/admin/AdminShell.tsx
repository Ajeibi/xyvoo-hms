"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, ChevronRight, LayoutDashboard, LogOut, Menu, PlusCircle, X } from "lucide-react";
import { LOGO_URL } from "@/constants/branding";
import { STAFF_ROLE_LABELS, staffHasRole, type StaffRole } from "@/lib/platform/staff-roles";
import { cn } from "@/lib/utils";

type NavItem = { icon: typeof LayoutDashboard; label: string; path: string; minRole: StaffRole };

const NAV_ITEMS: NavItem[] = [
  { icon: LayoutDashboard, label: "Dashboard", path: "/admin", minRole: "support" },
  { icon: Building2, label: "Tenants", path: "/admin/tenants", minRole: "support" },
  { icon: PlusCircle, label: "Onboard Hotel", path: "/admin/onboard", minRole: "onboarding" },
];

export type AdminShellStaff = { email: string; fullName: string; role: StaffRole };

/**
 * The XYVOO staff console frame: sidebar, signed-in staff member, sign-out.
 * On wide screens the sidebar is always there; below lg it is a drawer opened from the top bar.
 */
export default function AdminShell({ staff, children }: { staff: AdminShellStaff; children: React.ReactNode }) {
  const pathname = usePathname();
  const items = NAV_ITEMS.filter((item) => staffHasRole(staff, item.minRole));
  const [open, setOpen] = useState(false);

  // Close the drawer after moving to another page.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const logo = (
    <Link href="/admin" className="flex flex-col items-start gap-0.5">
      <Image src={LOGO_URL} alt="XYVOO" width={800} height={320} priority className="-ml-1 h-10 w-auto" />
      <span className="text-[10px] font-semibold uppercase leading-none tracking-widest text-slate-400">Staff</span>
    </Link>
  );

  return (
    // Pinned to the viewport so only <main> scrolls (the page itself never does: one scrollbar).
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-slate-50 lg:flex-row">
      {/* Top bar on phones and tablets */}
      <header className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5 lg:hidden">
        {logo}
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="staff-sidebar"
          className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue"
        >
          <Menu className="h-5 w-5" />
        </button>
      </header>

      {open ? <div className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[2px] lg:hidden" onClick={() => setOpen(false)} aria-hidden /> : null}

      <aside
        id="staff-sidebar"
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-white transition-transform duration-300 ease-out motion-reduce:transition-none",
          "lg:static lg:z-auto lg:w-60 lg:max-w-none lg:translate-x-0",
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full",
        )}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-5">
          {logo}
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close menu"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4" aria-label="Staff console">
          {items.map(({ icon: Icon, label, path }) => {
            const active = pathname === path || (path !== "/admin" && pathname.startsWith(`${path}/`));
            return (
              <Link
                key={path}
                href={path}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all",
                  active ? "bg-blue-50 text-blue-600" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                )}
              >
                <Icon className="h-4 w-4 flex-shrink-0" />
                <span className="flex-1">{label}</span>
                {active ? <ChevronRight className="h-3 w-3 opacity-40" /> : null}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-0.5 border-t border-slate-200 px-3 pb-4 pt-3">
          <div className="px-3 py-2">
            <p className="truncate text-xs font-semibold text-slate-800" title={staff.email}>
              {staff.fullName || staff.email}
            </p>
            <p className="truncate text-[11px] text-slate-400">
              {staff.fullName ? `${staff.email} · ` : ""}
              {STAFF_ROLE_LABELS[staff.role]}
            </p>
          </div>
          <form action="/auth/logout?redirect=/admin/login" method="post">
            <button
              type="submit"
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-500 transition-all hover:bg-slate-50 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </form>
        </div>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
