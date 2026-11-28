import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Store } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader, hmsButton } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { outletForPage } from "@/lib/hms/outlet-access";
import { OUTLET_PAGES, outletHomePath } from "@/lib/hms/outlet-keys";

export const metadata: Metadata = { title: "Point of sale" };

/** One page of a point of sale. Phase 1 builds the frame only; each page fills in its own phase. */
export default async function OutletSectionPage({ params }: { params: Promise<{ slug: string; id: string; section: string }> }) {
  const { slug, id, section } = await params;
  const page = OUTLET_PAGES.find((p) => p.section === section);
  if (!page) notFound();
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  // Not theirs, not this hotel's, or (for staff) paused: back to their own home.
  if (!outlet) redirect(access.homePath);
  if (!page.templates.includes(outlet.template)) redirect(outletHomePath(slug, outlet.id));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage>
        <HmsPageHeader eyebrow={outlet.name} meaning="stock" title={page.label} />
        <HmsEmptyState
          icon={Store}
          meaning="stock"
          title="Coming soon"
          description={`The ${page.label.toLowerCase()} page for ${outlet.name} is being built.`}
          action={
            <Link href={outletHomePath(slug, outlet.id)} className={hmsButton.secondary}>
              Back to {outlet.name}
            </Link>
          }
        />
      </HmsPage>
    </HMSLayout>
  );
}
