import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { AppsClient } from "@/components/hms/pwa/AppsClient";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { HMS_APPS } from "@/lib/hms/pwa/apps";
import { hmsPwaEnabled } from "@/lib/hms/pwa/flag";
import { appIconPath } from "@/lib/hms/pwa/manifest";
import { linkStatus, listInstallLinks } from "@/lib/hms/pwa/install-links";

export const metadata: Metadata = { title: "Apps" };

/** Department apps: install on this device, send a link, QR code, revoke. Owner and admin only. */
export default async function AppsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.isOwnerOrAdmin) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const { rows, missing } = tenant ? await listInstallLinks(createServerSupabaseClient(), tenant.id) : { rows: [], missing: false };

  return (
    <HMSLayout slug={slug} requiredSection="settings">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Settings"
          title="Department apps"
          description="Every department can run as its own app with its own name and icon. Install one on this computer, or send a staff member a link to install it on their own phone."
        />
        {!hmsPwaEnabled() ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Department apps are not part of this hotel&apos;s plan yet.</p>
        ) : (
          <AppsClient
            slug={slug}
            apps={HMS_APPS.map((a) => ({ id: a.id, name: a.name, shortName: a.shortName, description: a.description, themeColor: a.themeColor, iconSrc: appIconPath(a, "icon-192") }))}
            initialLinks={rows.map((r) => ({ ...r, status: linkStatus(r) }))}
            migrationMissing={missing}
          />
        )}
      </HmsPage>
    </HMSLayout>
  );
}
