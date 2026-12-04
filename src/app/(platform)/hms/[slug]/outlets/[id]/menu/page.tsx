import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import HotelMenuSetup from "@/components/hms/HotelMenuSetup";
import { HmsAlert, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { OutletSubNav } from "@/components/hms/outlets/OutletSubNav";
import { loadFnbOutletPage } from "@/lib/hms/outlet-fnb-page";

export const metadata: Metadata = { title: "Menu" };

/** The menu of a Bar / food point of sale: its own categories and items (outlets plan, Phase 9). */
export default async function OutletMenuPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access, outlet, config, canManage, paused, currency } = await loadFnbOutletPage(slug, id);
  const canEdit = canManage && (!paused || access.canAccessAllDepartments);

  return (
    <HMSLayout slug={slug} requiredSection="outlet">
      <HmsPage wide>
        <HmsPageHeader eyebrow={outlet.name} meaning="food" title="Menu" description="What this point of sale sells. Its POS uses this menu." />
        <OutletSubNav slug={slug} outletId={outlet.id} template={outlet.template} show={access.canAccessAllDepartments} />
        {canEdit ? (
          <HotelMenuSetup slug={slug} currency={currency} initial={config} singleOutlet />
        ) : (
          <>
            <HmsAlert
              message={paused ? "This point of sale is paused, so its menu can't be changed." : "Only the head of this point of sale can change its menu."}
            />
            <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
              {config.items.length === 0 ? (
                <li className="px-5 py-4 text-sm text-slate-600">No items on the menu yet.</li>
              ) : (
                config.items.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span className="font-medium text-slate-900">{item.name}</span>
                    <span className="tabular-nums text-slate-700">
                      {new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(Number(item.price) || 0)}
                      {item.is_available ? "" : " · sold out"}
                    </span>
                  </li>
                ))
              )}
            </ul>
          </>
        )}
      </HmsPage>
    </HMSLayout>
  );
}
