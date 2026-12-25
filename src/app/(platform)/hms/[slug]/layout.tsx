import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { DEFAULT_FB_TIME_ZONE } from "@/lib/hms/fb-price-rules";
import { HotelTimeZoneProvider } from "@/components/hms/HotelTimeZone";
import { listUserPlaces } from "@/lib/hms/groups/group-access";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import HMSLayoutShell from "@/components/hms/HMSLayoutShell";
import type { LockPerson } from "@/components/hms/LockScreen";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { listSwitchablePeople } from "@/lib/hms/session-switch";
import { AppDepartmentLock, type LockApps } from "@/components/hms/pwa/AppDepartmentLock";
import { HMS_APPS, appForDepartmentRole, appsForDepartmentRoles, shortcutPath } from "@/lib/hms/pwa/apps";
import { hotelIconPath } from "@/lib/hms/pwa/manifest";
import { LOCK_COVER_SCRIPT, LOCK_COVER_STYLE } from "@/lib/hms/pwa/lock-cover";
import { OfflineProvider } from "@/components/hms/pwa/offline/OfflineProvider";
import { DEPARTMENT_ROLE_SCOPES } from "@/lib/hms/department-access";
import { CardBlockSkeleton, PageHeaderSkeleton } from "@/components/hms/PageSkeletons";
import SupportBanner from "@/components/admin/SupportBanner";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  const name = access.hotelDisplayName || "Hotel Management";
  return {
    title: {
      default: `${name} · Dashboard | XYVOO HMS`,
      template: `%s · ${name} | XYVOO HMS`,
    },
  };
}

/** When this page was made on the server (ms). */
function renderedAt() {
  return String(Date.now());
}

/**
 * Persistent HMS shell layout for all /hms/[slug]/* routes.
 *
 * By placing the shell here (as a Next.js route layout), it is mounted ONCE
 * and stays mounted during client-side navigation between pages inside the
 * same [slug] segment. This prevents the header/sidebar from flashing away
 * on every navigation.
 *
 * The Suspense boundary wraps only {children} (the page slot), not
 * HMSLayoutShell. Wrapping the shell itself would make it re-suspend (and
 * remount, losing sidebar/scroll state) whenever a slow page navigates in —
 * which is what caused the header/sidebar to intermittently blank out until
 * a manual refresh. Scoping Suspense to the page slot keeps the shell
 * mounted and only shows a fallback for the content area while a slow page
 * loads.
 *
 * Individual pages still use HMSLayout (the section-guard component) which
 * only enforces auth + section access and renders {children} — it no longer
 * renders the shell itself.
 */
export default async function HmsSlugLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);

  if (!access.userId || access.notMember) {
    redirect(access.homePath);
  }
  // A suspended login is shut out at once; a new one must replace its temporary password first.
  if (access.status === "suspended") {
    redirect("/auth/login?notice=suspended");
  }
  if (access.mustChangePassword) {
    redirect(`/auth/change-password?from=${encodeURIComponent(`/hms/${slug}`)}`);
  }

  const [tenant, places] = await Promise.all([
    getHotelTenantBySlug(slug),
    // The hotel switcher; a failure here must never stop the hotel's own pages.
    listUserPlaces(access.userId).catch(() => []),
  ]);
  const currency = normalizePricingSetup(tenant?.pricing_setup).currency;

  // Shared-screen lock: who can take the keys, and how long before the screen locks itself.
  // Any failure (migration not run yet) just leaves the lock off.
  let lockPeople: LockPerson[] = [];
  let idleLockMinutes = 0;
  let timeZone = DEFAULT_FB_TIME_ZONE;
  if (tenant) {
    const sessionUserId = access.sessionUserId ?? access.userId;
    try {
      const service = createServerSupabaseClient();
      const [people, settings, hotelZone] = await Promise.all([
        listSwitchablePeople(service, tenant.id, sessionUserId),
        service
          .schema("hotel")
          .from("security_settings")
          .select("idle_lock_enabled, idle_lock_minutes")
          .eq("tenant_id", tenant.id)
          .maybeSingle(),
        getHotelTimeZone(service, tenant.id),
      ]);
      timeZone = hotelZone;
      lockPeople = people;
      const enabled = settings.error ? true : (settings.data?.idle_lock_enabled ?? true);
      const minutes = settings.error ? 5 : (settings.data?.idle_lock_minutes ?? 5);
      // Only lock when someone has a PIN to unlock with; otherwise nobody could get back in.
      const canUnlock = people.some((p) => p.userId === sessionUserId && p.hasPin && !p.pinLocked);
      idleLockMinutes = enabled && canUnlock ? Number(minutes) : 0;
    } catch {
      lockPeople = [];
    }
  }

  const lockApps: LockApps = Object.fromEntries(
    HMS_APPS.map((a) => [a.id, { name: a.name, shortName: a.shortName, themeColor: a.themeColor, backgroundColor: a.backgroundColor, iconSrc: hotelIconPath(slug, a, "icon-192") }]),
  );

  const offlineApp = appForDepartmentRole(access.canAccessAllDepartments ? null : access.departmentRole)?.id ?? "manager";
  // The screens this login keeps offline (OF-2): home, its sidebar (only its own departments) and its apps' shortcuts.
  const offlineApps = access.canAccessAllDepartments ? [appForDepartmentRole(null)] : appsForDepartmentRoles(access.departmentRoles);
  const offlineScreens = [
    access.homePath,
    ...access.navItems.map((n) => n.path),
    ...offlineApps.flatMap((a) => (a ? a.shortcuts.map((sc) => shortcutPath(slug, sc)) : [])),
    // A whole-hotel login also keeps each department's own screens (Front Desk > Arrivals and so on), after the
    // main ones; the list stops at 60 screens.
    ...(access.canAccessAllDepartments ? Object.values(DEPARTMENT_ROLE_SCOPES).flatMap((d) => d.navItems(slug).map((n) => n.path)) : []),
  ];

  return (
    <OfflineProvider slug={slug} userId={access.userId} app={offlineApp} showTools={access.isOwnerOrAdmin} screens={offlineScreens}>
    {/* Tells the service worker whose page this is (it saves a copy only for that person) and when it was made,
        which the offline strip shows as "data as of". */}
    <span hidden data-hms-page-user={access.userId} data-hms-slug={slug} data-hms-as-of={renderedAt()} data-hms-locked={access.locked ? "1" : undefined} />
    {/* Hides a saved copy of a page that has since been locked, until the lock is up. */}
    <style dangerouslySetInnerHTML={{ __html: LOCK_COVER_STYLE }} />
    <script dangerouslySetInnerHTML={{ __html: LOCK_COVER_SCRIPT }} />
    <AppDepartmentLock apps={lockApps} userAppId={appForDepartmentRole(access.departmentRole)?.id ?? null} userAppIds={appsForDepartmentRoles(access.departmentRoles).map((a) => a.id)} allDepartments={access.canAccessAllDepartments}>
    <HMSLayoutShell
      slug={slug}
      currency={currency}
      hotelDisplayName={access.hotelDisplayName}
      logoUrl={access.logoUrl}
      currentUserName={access.currentUserName}
      roleLabel={access.roleLabel}
      homePath={access.homePath}
      settingsPath={access.settingsPath}
      canAccessAllDepartments={access.canAccessAllDepartments}
      navItems={access.navItems}
      places={places}
      locked={Boolean(access.locked)}
      lockPeople={lockPeople}
      lockUserId={access.sessionUserId ?? access.userId}
      idleLockMinutes={idleLockMinutes}
    >
      <Suspense
        fallback={
          <div className="px-8 py-8">
            <PageHeaderSkeleton />
            <div className="mt-6 space-y-4">
              <CardBlockSkeleton lines={4} />
              <CardBlockSkeleton lines={4} />
            </div>
          </div>
        }
      >
        <HotelTimeZoneProvider timeZone={timeZone}>{children}</HotelTimeZoneProvider>
      </Suspense>
    </HMSLayoutShell>
    {access.supportUntil ? <SupportBanner tenantName={access.hotelDisplayName} until={access.supportUntil} product="hotel" /> : null}
    </AppDepartmentLock>
    </OfflineProvider>
  );
}
