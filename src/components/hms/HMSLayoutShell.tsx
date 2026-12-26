"use client";

import Link from "next/link";
import { ScreenTitle } from "@/components/hms/ScreenTitle";
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FrontDeskCheckoutDialog } from "@/components/hms/frontdesk/checkout/FrontDeskCheckoutDialog";
import {
  OPEN_CHECKOUT_EVENT,
  type OpenCheckoutDetail,
} from "@/lib/hms/open-checkout-bus";
import {
  ArrowLeft,
  ArrowLeftRight,
  BedDouble,
  Bell,
  CalendarDays,
  ChartNoAxesColumn,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  DoorOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Store,
  Search,
  Settings,
  Soup,
  Sparkles,
  Trash2,
  Truck,
  KeyRound,
  Lock,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import type { HmsNavIconKey, HmsNavItem } from "@/lib/hms/department-access";
import { getFrontDeskNavItems } from "@/lib/hms/department-access";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OfflineStatusChip } from "@/components/hms/pwa/offline/OfflineStatusChip";
import { ApprovalsChip } from "@/components/hms/manager/ApprovalsChip";
import { AttentionChip } from "@/components/hms/attention/AttentionChip";
import { OfflineStrip } from "@/components/hms/pwa/offline/OfflineStrip";
import { HmsNotificationsBell } from "@/components/hms/header/HmsNotificationsBell";
import { HmsQuickActionsMenu } from "@/components/hms/header/HmsQuickActionsMenu";
import { HMS_MEANING, NAV_ICON_MEANING } from "@/components/hms/meaning";
import { ResponsiveTables } from "@/components/hms/ResponsiveTables";
import { PlaceSwitcher } from "@/components/hms/groups/PlaceSwitcher";
import type { UserPlace } from "@/lib/hms/groups/group-types";
import LockScreen, { type LockPerson } from "@/components/hms/LockScreen";
import { ShiftButton } from "@/components/hms/shifts/ShiftButton";

type HMSLayoutShellProps = {
  children: React.ReactNode;
  slug: string;
  currency: string;
  hotelDisplayName: string;
  logoUrl: string | null;
  currentUserName: string;
  roleLabel: string;
  homePath: string;
  settingsPath: string;
  canAccessAllDepartments: boolean;
  navItems: HmsNavItem[];
  /** Hotels and groups this login can reach; the switcher only shows when there is more than one. */
  places?: UserPlace[];
  /** Per-person logins: the screen is locked until someone enters their PIN. */
  locked?: boolean;
  /** People who can take the keys on this screen. */
  lockPeople?: LockPerson[];
  /** The login this screen is signed in with; the lock screen asks for this person's PIN only. */
  lockUserId?: string;
  /** Lock after this many idle minutes; 0 = never. */
  idleLockMinutes?: number;
};

/** Matches Tailwind's `md` breakpoint: below it the sidebar becomes a drawer. */
const DESKTOP_QUERY = "(min-width: 48rem)";

function subscribeToDesktopQuery(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const ICON_MAP: Record<HmsNavIconKey, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  frontdesk: LayoutDashboard,
  reservations: CalendarDays,
  rooms: BedDouble,
  guests: Users,
  accounts: Wallet,
  "restaurant-bar": Soup,
  kitchen: Soup,
  inventory: ClipboardList,
  procurement: ClipboardList,
  housekeeping: Sparkles,
  maintenance: Settings,
  hr: Users,
  revenue: ChartNoAxesColumn,
  settings: Settings,
  bell: Bell,
  moon: Moon,
  doorOpen: DoorOpen,
  package: Package,
  truck: Truck,
  arrowLeftRight: ArrowLeftRight,
  clipboardCheck: ClipboardCheck,
  trash2: Trash2,
  store: Store,
};

export default function HMSLayoutShell({
  children,
  slug,
  currency,
  hotelDisplayName,
  logoUrl,
  currentUserName,
  roleLabel,
  homePath,
  settingsPath,
  canAccessAllDepartments,
  navItems,
  places = [],
  locked = false,
  lockPeople = [],
  lockUserId,
  idleLockMinutes = 0,
}: HMSLayoutShellProps) {
  const [switchOpen, setSwitchOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const frontDeskBase = `/hms/${slug}/frontdesk`;
  const showFrontDeskCta =
    pathname === frontDeskBase || pathname.startsWith(`${frontDeskBase}/`);
  const checkInPath = `${frontDeskBase}/check-in`;
  const isOnHome = pathname === homePath;
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutPrefill, setCheckoutPrefill] = useState<OpenCheckoutDetail>({});
  const activeNavKey =
    navItems
      .filter((item) => pathname === item.path || pathname.startsWith(`${item.path}/`))
      .sort((left, right) => right.path.length - left.path.length)[0]?.key ?? null;
  // Desktop: whether the sidebar is wide (labels) or narrow (icons only).
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Phones: whether the sidebar drawer is showing over the page.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [lastPathname, setLastPathname] = useState(pathname);
  const isDesktop = useSyncExternalStore(
    subscribeToDesktopQuery,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sidebarId = `hms-sidebar-${slug}`;
  const [frontDeskNavOpen, setFrontDeskNavOpen] = useState(false);
  const frontDeskDrawerRef = useRef<HTMLElement | null>(null);
  const logoutFormId = `hms-account-logout-${slug}`;
  const mainRef = useRef<HTMLElement | null>(null);
  const showFrontDeskNavShortcut = canAccessAllDepartments && showFrontDeskCta;
  const frontDeskNavItems = showFrontDeskNavShortcut ? getFrontDeskNavItems(slug) : [];

  // Close the drawer whenever the page changes.
  if (lastPathname !== pathname) {
    setLastPathname(pathname);
    setMobileNavOpen(false);
    if (!isDesktop) setFrontDeskNavOpen(false);
  }

  const closeMobileNav = useCallback(() => {
    setMobileNavOpen(false);
    menuButtonRef.current?.focus();
  }, []);

  const toggleSidebar = () => {
    if (isDesktop) {
      setSidebarOpen((open) => !open);
    } else {
      setMobileNavOpen((open) => !open);
    }
  };

  // Leave the drawer closed if the window grows to desktop width.
  if (isDesktop && mobileNavOpen) {
    setMobileNavOpen(false);
  }

  // While the drawer is open: focus moves into it, Escape closes it and Tab stays inside it.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const drawer = sidebarRef.current;
    const focusable = () =>
      Array.from(drawer?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? []);
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMobileNav();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!drawer?.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen, closeMobileNav]);

  // Phones: the front desk links drawer takes focus when it opens and Escape closes it.
  useEffect(() => {
    if (isDesktop || !frontDeskNavOpen) return;
    frontDeskDrawerRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setFrontDeskNavOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isDesktop, frontDeskNavOpen]);

  useEffect(() => {
    const onOpenCheckout = (e: Event) => {
      const detail = (e as CustomEvent<OpenCheckoutDetail>).detail ?? {};
      setCheckoutPrefill(detail);
      setCheckoutOpen(true);
    };
    window.addEventListener(OPEN_CHECKOUT_EVENT, onOpenCheckout);
    return () => window.removeEventListener(OPEN_CHECKOUT_EVENT, onOpenCheckout);
  }, []);

  useEffect(() => {
    if (!showFrontDeskCta) return;
    const room = searchParams.get("checkoutRoom");
    const reservationId = searchParams.get("checkoutReservation");
    if (searchParams.get("checkout") === "1" && (room || reservationId)) {
      setCheckoutPrefill({ roomCode: room ?? undefined, reservationId: reservationId ?? undefined });
      setCheckoutOpen(true);
    }
  }, [searchParams, showFrontDeskCta]);

  useEffect(() => {
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverflow = document.body.style.overflow;

    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";

    // Reset scroll positions of document and window
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);

    return () => {
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overflow = previousBodyOverflow;
    };
  }, []);

  /**
   * Robust hash-scroll handler:
   * 1. Decodes and normalizes hash (supports spaces, dashes, underscores).
   * 2. Resets document & window scroll to prevent the header from scrolling away.
   * 3. Walks up parent tree to reset any scroll position forced on overflow:hidden parents.
   * 4. Scrolls the <main> container to the target section.
   */
  useEffect(() => {
    const doScroll = () => {
      const hash = window.location.hash.slice(1);
      if (!hash) return;

      const main = mainRef.current;
      if (!main) return;

      const decoded = decodeURIComponent(hash);
      const target =
        document.getElementById(decoded) ||
        document.getElementById(hash) ||
        document.getElementById(decoded.replace(/[\s_]+/g, "-")) ||
        document.getElementById(hash.replace(/[\s_]+/g, "-"));

      if (!target) return;

      // Reset document and window scroll
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      window.scrollTo(0, 0);

      // Reset any scroll that the browser forced on overflow:hidden parents
      let parent = target.parentElement;
      while (parent && parent !== document.body) {
        if (parent !== main && parent.scrollTop > 0) {
          parent.scrollTop = 0;
        }
        parent = parent.parentElement;
      }

      const HEADER_HEIGHT = 72; // 4.5rem — matches h-[4.5rem] on the header
      const targetTop =
        target.getBoundingClientRect().top -
        main.getBoundingClientRect().top +
        main.scrollTop -
        HEADER_HEIGHT -
        16;
      main.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    };

    let rafId: number;
    let timerId: ReturnType<typeof setTimeout>;

    rafId = requestAnimationFrame(() => {
      timerId = setTimeout(doScroll, 100);
    });

    window.addEventListener("hashchange", doScroll);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      window.removeEventListener("hashchange", doScroll);
    };
  }, [pathname]);

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50">
      <ScreenTitle slug={slug} hotelName={hotelDisplayName || "Hotel Management"} />
      {mobileNavOpen ? (
        <div
          aria-hidden
          onClick={closeMobileNav}
          className="fixed inset-0 z-40 bg-slate-950/75 md:hidden"
        />
      ) : null}

      <aside
        ref={sidebarRef}
        id={sidebarId}
        data-tour="sidebar"
        role={mobileNavOpen ? "dialog" : undefined}
        aria-modal={mobileNavOpen ? true : undefined}
        aria-label="Main menu"
        // A closed drawer is off screen: keep it out of the Tab order and screen readers.
        inert={!isDesktop && !mobileNavOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-64 max-w-[85vw] shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white shadow-xl transition-[translate] duration-300 md:static md:z-auto md:max-w-none md:translate-x-0 md:shadow-none md:transition-[width] ${
          mobileNavOpen ? "translate-x-0" : "-translate-x-full"
        } ${sidebarOpen ? "md:w-56" : "md:w-20"}`}
      >
        <div
          className={`flex h-18 shrink-0 items-center border-b border-slate-200 px-5 ${
            sidebarOpen ? "" : "md:px-3"
          }`}
        >
          <div className={`flex w-full items-center gap-2 ${sidebarOpen ? "" : "md:justify-center"}`}>
            {logoUrl ? (
              <img
                src={logoUrl}
                alt="Hotel logo"
                className="h-7 w-7 rounded-lg border border-slate-200 bg-slate-50 object-contain"
              />
            ) : (
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-white">
                {(hotelDisplayName || slug).charAt(0).toUpperCase() || "H"}
              </div>
            )}
            <div className={`min-w-0 flex-1 ${sidebarOpen ? "" : "md:hidden"}`}>
              <p className="truncate text-xs font-semibold text-slate-800">
                {hotelDisplayName || "Hotel"}
              </p>
              <p className="text-[10px] uppercase tracking-wider text-slate-400">
                {roleLabel}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={closeMobileNav}
              className="size-9 shrink-0 rounded-xl text-slate-500 md:hidden"
              aria-label="Close menu"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>

        <nav className={`min-h-0 flex-1 space-y-0.5 overflow-y-auto px-3 py-3 ${sidebarOpen ? "" : "md:px-2"}`}>
          {navItems.map(({ key, icon, label, path, tourTarget, group }, index) => {
            const Icon = ICON_MAP[icon];
            const active = activeNavKey === key;
            // A person who holds several departments sees a heading above each one's items.
            const heading = group && group !== navItems[index - 1]?.group ? group : null;
            return (
              <Fragment key={key}>
              {heading ? (
                <p className={`px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400 ${sidebarOpen ? "" : "md:hidden"}`}>{heading}</p>
              ) : null}
              <Link
                href={path}
                title={label}
                aria-label={label}
                data-tour={tourTarget}
                onClick={() => setMobileNavOpen(false)}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-medium transition-colors md:py-1.5 ${
                  sidebarOpen ? "" : "md:justify-center md:gap-0 md:px-0"
                } ${
                  active
                    ? "bg-blue-50 text-blue-900"
                    : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <NavIconChip Icon={Icon} iconKey={icon} active={active} />
                <span className={sidebarOpen ? "" : "md:hidden"}>{label}</span>
              </Link>
              </Fragment>
            );
          })}
        </nav>

        <div className={`border-t border-slate-100 px-3 pb-4 pt-3 ${sidebarOpen ? "" : "md:px-2"}`}>
          {!isOnHome && (
            <Link
              href={homePath}
              title="Back to Dashboard"
              aria-label="Back to Dashboard"
              onClick={() => setMobileNavOpen(false)}
              className={`flex items-center gap-2 px-3 py-2 text-xs text-slate-400 transition-colors hover:text-slate-600 ${
                sidebarOpen ? "" : "md:justify-center md:gap-0 md:px-0 md:py-3"
              }`}
            >
              <ArrowLeft className="h-3 w-3" />
              <span className={sidebarOpen ? "" : "md:hidden"}>Back to Dashboard</span>
            </Link>
          )}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-18 shrink-0 items-center border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="flex w-full min-w-0 items-center justify-between gap-1 px-2 sm:gap-6 sm:px-6">
            {/* On a phone the menu button keeps its full size and the search box makes room for the chips. */}
            <div className="flex shrink-0 items-center gap-2 sm:min-w-0 sm:flex-1 sm:gap-4">
              <Button
                ref={menuButtonRef}
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleSidebar}
                className="size-10 shrink-0 rounded-xl text-slate-600"
                aria-controls={sidebarId}
                aria-expanded={isDesktop ? undefined : mobileNavOpen}
                aria-label={
                  isDesktop
                    ? sidebarOpen ? "Hide sidebar" : "Show sidebar"
                    : mobileNavOpen ? "Close menu" : "Open menu"
                }
              >
                <Menu className="h-5 w-5" />
              </Button>

              {/* The front desk bar also holds check-in and check-out: the search box gives way until there is room. */}
              <div className={`relative min-w-0 w-full max-w-xl ${showFrontDeskCta ? "hidden min-[1800px]:block" : "hidden sm:block"}`}>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  placeholder="Search guests, reservations, rooms..."
                  className="h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm text-slate-800 outline-none transition-colors focus:border-blue-300 focus:bg-white"
                />
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5 sm:gap-2 min-[1800px]:gap-4">
              <form id={logoutFormId} action="/auth/logout" method="post" hidden />
              <OfflineStatusChip />
              {canAccessAllDepartments ? <ApprovalsChip slug={slug} /> : null}
              <AttentionChip slug={slug} />
              <ShiftButton slug={slug} />
              <PlaceSwitcher places={places} current={{ kind: "hotel", slug }} />

              {showFrontDeskCta ? (
                <>
                  <HmsQuickActionsMenu slug={slug} />
                  {pathname !== checkInPath ? (
                    <Button
                      asChild
                      className="hidden h-10 rounded-xl px-4 font-semibold sm:inline-flex"
                    >
                      <Link href={checkInPath}>
                        <UserPlus className="h-4 w-4" aria-hidden />
                        <span>
                          Check In<span className="hidden min-[1800px]:inline"> Guest</span>
                        </span>
                      </Link>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="hidden h-10 rounded-xl border-orange-200 px-4 font-semibold text-orange-800 hover:bg-orange-50 sm:inline-flex"
                    onClick={() => {
                      setCheckoutPrefill({});
                      setCheckoutOpen(true);
                    }}
                  >
                    <LogOut className="h-4 w-4" aria-hidden />
                    <span>
                      Check Out<span className="hidden min-[1800px]:inline"> Guest</span>
                    </span>
                  </Button>
                </>
              ) : null}

              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="group h-auto gap-3 rounded-full px-1 py-1.5 text-left text-slate-700 sm:px-2"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-xs font-semibold text-slate-700">
                      {(currentUserName || hotelDisplayName || "H").charAt(0).toUpperCase()}
                    </div>
                    <div className="hidden min-w-0 sm:block">
                      <p className="max-w-45 truncate text-sm font-medium text-slate-800">
                        {currentUserName || hotelDisplayName || "Hotel"}
                      </p>
                      <p className="text-[10px] uppercase tracking-wider text-slate-400">
                        {roleLabel}
                      </p>
                    </div>
                    <ChevronDown className="hidden h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 group-data-[state=open]:rotate-180 sm:block" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  sideOffset={8}
                  className="w-56 rounded-2xl border border-slate-200 bg-white p-2 shadow-lg shadow-slate-200/70"
                >
                  <DropdownMenuLabel className="border-b border-slate-100 px-3 py-2 font-normal">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {currentUserName || hotelDisplayName || "Hotel"}
                    </p>
                    <p className="text-xs font-normal text-slate-500">{roleLabel}</p>
                  </DropdownMenuLabel>
                  {canAccessAllDepartments ? (
                    <>
                      <DropdownMenuSeparator className="bg-slate-100" />
                      <DropdownMenuItem asChild className="cursor-pointer rounded-xl px-0 py-0 focus:bg-slate-50">
                        <Link
                          href={settingsPath}
                          className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-slate-700 outline-none hover:bg-slate-50 hover:text-slate-900"
                        >
                          <Settings className="h-4 w-4" />
                          Open settings
                        </Link>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuSeparator className="bg-slate-100" />
                  <DropdownMenuItem className="cursor-pointer rounded-xl px-3 py-2 text-sm text-slate-700" onSelect={() => setSwitchOpen(true)}>
                    <Lock className="h-4 w-4" />
                    Lock / switch user
                  </DropdownMenuItem>
                  <DropdownMenuItem className="cursor-pointer rounded-xl px-3 py-2 text-sm text-slate-700" onSelect={() => setPinOpen(true)}>
                    <KeyRound className="h-4 w-4" />
                    My PIN
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="bg-slate-100" />
                  <DropdownMenuItem variant="destructive" asChild className="cursor-pointer rounded-xl px-0 py-0">
                    <Button
                      type="submit"
                      variant="ghost"
                      form={logoutFormId}
                      className="h-auto w-full justify-start gap-3 rounded-xl px-3 py-2 text-sm text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                    >
                      <LogOut className="h-4 w-4" />
                      Sign out
                    </Button>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <HmsNotificationsBell slug={slug} />

              {showFrontDeskNavShortcut ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setFrontDeskNavOpen((open) => !open)}
                  className="size-10 shrink-0 rounded-xl text-slate-600"
                  aria-label={frontDeskNavOpen ? "Hide front desk links" : "Show front desk links"}
                  title="Front desk links"
                >
                  <Menu className="h-5 w-5" />
                </Button>
              ) : null}
            </div>
          </div>
        </header>
        <OfflineStrip />

        <main ref={mainRef} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto pb-12 max-md:wrap-break-word sm:pb-0">{children}</main>
        <ResponsiveTables />
        <LockScreen
          slug={slug}
          locked={locked}
          people={lockPeople}
          lockUserId={lockUserId}
          idleMinutes={idleLockMinutes}
          switchOpen={switchOpen}
          onSwitchClose={() => setSwitchOpen(false)}
          pinOpen={pinOpen}
          onPinClose={() => setPinOpen(false)}
        />
      </div>

      {showFrontDeskNavShortcut && frontDeskNavOpen ? (
        <div
          aria-hidden
          onClick={() => setFrontDeskNavOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/75 md:hidden"
        />
      ) : null}

      {showFrontDeskNavShortcut ? (
        <aside
          ref={frontDeskDrawerRef}
          aria-label="Front desk links"
          role={!isDesktop && frontDeskNavOpen ? "dialog" : undefined}
          aria-modal={!isDesktop && frontDeskNavOpen ? true : undefined}
          // A closed drawer is off screen: keep it out of the Tab order and screen readers.
          inert={!frontDeskNavOpen}
          className={`flex shrink-0 flex-col overflow-hidden bg-white md:transition-[width,border-color] md:duration-300 max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-50 max-md:w-56 max-md:max-w-[85vw] max-md:transition-transform max-md:duration-300 ${
            frontDeskNavOpen
              ? "border-slate-200 max-md:translate-x-0 max-md:shadow-xl md:w-56 md:border-l"
              : "max-md:translate-x-full md:w-0 md:border-l-0"
          }`}
        >
          <div className="flex h-18 w-full shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-5 md:w-56">
            <p className="truncate text-xs font-semibold uppercase tracking-wider text-slate-400">
              Front desk links
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setFrontDeskNavOpen(false)}
              className="size-9 shrink-0 rounded-xl text-slate-500 md:hidden"
              aria-label="Close front desk links"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          <nav className="min-h-0 w-full flex-1 space-y-0.5 overflow-y-auto px-3 py-3 md:w-56">
            {frontDeskNavItems.map(({ key, icon, label, path }) => {
              const Icon = ICON_MAP[icon];
              const active = pathname === path || pathname.startsWith(`${path}/`);
              return (
                <Link
                  key={key}
                  href={path}
                  onClick={() => {
                    if (!isDesktop) setFrontDeskNavOpen(false);
                  }}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-medium transition-colors md:py-1.5 ${
                    active
                      ? "bg-blue-50 text-blue-900"
                      : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <NavIconChip Icon={Icon} iconKey={icon} active={active} />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        </aside>
      ) : null}

      {showFrontDeskCta ? (
        <FrontDeskCheckoutDialog
          slug={slug}
          currency={currency}
          open={checkoutOpen}
          onOpenChange={setCheckoutOpen}
          initialRoomCode={checkoutPrefill.roomCode}
          initialReservationId={checkoutPrefill.reservationId}
        />
      ) : null}
    </div>
  );
}

/** A menu icon on its meaning tint, so each part of the hotel keeps one colour everywhere. */
function NavIconChip({
  Icon,
  iconKey,
  active,
}: {
  Icon: React.ComponentType<{ className?: string }>;
  iconKey: HmsNavIconKey;
  active: boolean;
}) {
  const tone = HMS_MEANING[NAV_ICON_MEANING[iconKey] ?? "neutral"];
  return (
    <span
      aria-hidden
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${active ? "bg-white shadow-sm" : tone.tint}`}
    >
      <Icon className={`h-4 w-4 ${tone.icon}`} />
    </span>
  );
}
