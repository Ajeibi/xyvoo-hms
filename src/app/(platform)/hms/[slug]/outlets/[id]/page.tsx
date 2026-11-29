import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Store } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsPage, HmsPageHeader, HmsPill, HmsWarning, hmsButton } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { outletForPage } from "@/lib/hms/outlet-access";
import { OUTLET_PAGES, outletHomePath, templateLabel } from "@/lib/hms/outlet-keys";

export const metadata: Metadata = { title: "Point of sale" };

/** A point of sale's home. Its pages fill in over the outlets plan's phases; this lists what is coming. */
export default async function OutletHomePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, id) : null;
  // Not theirs, not this hotel's, or (for staff) paused: back to their own home.
  if (!outlet) redirect(access.homePath);
  const pages = OUTLET_PAGES.filter((p) => p.templates.includes(outlet.template));

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage>
        <HmsPageHeader
          eyebrow={templateLabel(outlet.template)}
          meaning="stock"
          title={outlet.name}
          description={
            outlet.template === "fnb"
              ? "Runs on the restaurant and bar system. Linking it to its own menu and POS comes in a later update."
              : "Its own products, stock, till, shifts and reports, separate from the hotel store."
          }
          actions={
            access.isOwnerOrAdmin ? (
              <Link href={`/hms/${slug}/settings/outlets`} className={hmsButton.secondary}>
                Settings
              </Link>
            ) : null
          }
        />
        {outlet.status === "paused" ? (
          <HmsWarning title="Paused">Nothing can be sold or bought here until an owner or admin switches it back on. Its records are kept.</HmsWarning>
        ) : null}
        <HmsCard title="How it runs" icon={Store} meaning="stock">
          <div className="flex flex-wrap gap-2">
            <HmsPill tone={outlet.status === "paused" ? "amber" : "green"}>{outlet.status === "paused" ? "Paused" : "Open"}</HmsPill>
            {outlet.template !== "fnb" ? <HmsPill>{outlet.buyingMode === "own" ? "Buys from its own suppliers" : "Hotel purchasing buys for it"}</HmsPill> : null}
            <HmsPill>
              {outlet.booksMode === "hotel" ? "Money goes into the hotel's books" : "Keeps separate books"}
              {outlet.booksModeFrom ? ` (from ${outlet.booksModeFrom})` : ""}
            </HmsPill>
          </div>
        </HmsCard>
        {pages.length > 0 ? (
          <HmsCard title="Pages" description="The rest open as each part is built." meaning="stock">
            <ul className="divide-y divide-slate-100">
              {pages.map((p) => (
                <li key={p.section} className="flex items-center justify-between py-2.5 text-sm">
                  <Link href={`${outletHomePath(slug, outlet.id)}/${p.section}`} className="font-medium text-slate-900 hover:underline">
                    {p.label}
                  </Link>
                  {p.built ? <span className="text-emerald-700">Open</span> : <span className="text-slate-500">Coming soon</span>}
                </li>
              ))}
            </ul>
          </HmsCard>
        ) : null}
      </HmsPage>
    </HMSLayout>
  );
}
