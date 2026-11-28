import { cache } from "react";
import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHmsApp } from "@/lib/hms/pwa/apps";
import { hmsPwaEnabled } from "@/lib/hms/pwa/flag";
import { appManifestPath, hotelIconPath } from "@/lib/hms/pwa/manifest";
import { checkInstallToken } from "@/lib/hms/pwa/install-links";
import { InstallAppClient } from "@/components/hms/pwa/InstallAppClient";

/*
 * /hms/{slug}/install/{dept} (rewritten to here). The only page that carries a department's manifest
 * link: it works for a signed-in admin or owner, or for anyone holding a valid install link. Staff
 * pages carry no manifest, so staff never get an Install option on their own.
 */
type Props = { params: Promise<{ slug: string; dept: string }>; searchParams: Promise<{ t?: string }> };

/** Once per request: the metadata and the page both ask, and a link open is counted once. */
const resolveVisit = cache(async (slug: string, dept: string, token: string | undefined) => {
  const app = getHmsApp(dept);
  const tenant = app ? await getHotelTenantBySlug(slug) : null;
  if (!app || !tenant || !hmsPwaEnabled()) return null;
  const access = await getHmsAccessContext(slug);
  const isAdmin = Boolean(access.userId) && access.isOwnerOrAdmin;
  const link = isAdmin ? null : await checkInstallToken(tenant.id, app.id, token);
  return { app, tenant, isAdmin, link, allowed: isAdmin || link?.valid === true };
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug, dept } = await params;
  const visit = await resolveVisit(slug, dept, (await searchParams).t);
  if (!visit) return { title: "Install", robots: { index: false } };
  const { app } = visit;
  return {
    title: `Install ${app.name}`,
    robots: { index: false, follow: false },
    // Only a visitor who may install carries this department's manifest; anyone else gets a plain page.
    ...(visit.allowed ? { manifest: appManifestPath(slug, app.id) } : {}),
    appleWebApp: { capable: true, title: app.shortName, statusBarStyle: "default" },
    icons: { apple: [{ url: hotelIconPath(slug, app, "apple-touch-icon-180"), sizes: "180x180" }] },
    other: { "mobile-web-app-capable": "yes" },
  };
}

export async function generateViewport({ params }: Props): Promise<Viewport> {
  const app = getHmsApp((await params).dept);
  return { themeColor: app?.themeColor };
}

export default async function InstallPage({ params, searchParams }: Props) {
  const { slug, dept } = await params;
  const { t } = await searchParams;
  const visit = await resolveVisit(slug, dept, t);
  if (!visit) notFound();
  const { app, tenant, isAdmin, link, allowed } = visit;

  const hotelName = tenant.display_name?.trim() || tenant.name?.trim() || slug;

  return (
    <InstallAppClient
      slug={slug}
      hotelName={allowed ? hotelName : null}
      allowed={allowed}
      denied={link && !link.valid ? link.reason : null}
      isAdminSession={isAdmin}
      app={{
        id: app.id,
        name: app.name,
        shortName: app.shortName,
        description: app.description,
        themeColor: app.themeColor,
        backgroundColor: app.backgroundColor,
        iconSrc: hotelIconPath(slug, app, "icon-192"),
        startPath: app.homePath(slug),
      }}
    />
  );
}
