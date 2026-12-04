import Link from "next/link";
import { BedDouble } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { FbBillRatesSetup } from "@/components/hms/fb/FbBillRatesSetup";
import { FbCourseSetup } from "@/components/hms/fb/FbCourseSetup";
import { FbModifierGroupsSetup } from "@/components/hms/fb/FbModifierGroupsSetup";
import { FbPriceRulesSetup } from "@/components/hms/fb/FbPriceRulesSetup";
import { FbRestaurantBarShell } from "@/components/hms/fb/FbRestaurantBarShell";
import HotelMenuSetup from "@/components/hms/HotelMenuSetup";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { loadHotelMenuSetupModel } from "@/lib/hms/load-fb-pages";

export default async function RestaurantBarSettingsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [tenant, model, access] = await Promise.all([
    getHotelTenantBySlug(slug),
    loadHotelMenuSetupModel(slug),
    getHmsAccessContext(slug),
  ]);

  return (
    <HMSLayout slug={slug} requiredSection="restaurant-bar-settings">
      {model && tenant ? (
        <FbRestaurantBarShell
          slug={model.slug}
          tenantId={tenant.id}
          observerMode={access.canAccessAllDepartments}
          showDepartmentNav={access.canAccessAllDepartments}
        >
          <Link
            href={`/hms/${model.slug}/restaurant-bar/settings/room-service`}
            className="mb-6 flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-sm hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <BedDouble className="h-5 w-5 shrink-0 text-sky-700" aria-hidden />
            <span>
              <span className="block font-heading text-base font-semibold text-slate-900">Room service</span>
              <span className="block text-sm text-slate-600">Let guests order from their room, set the hours and outlet, and print the hotel&rsquo;s room service QR code.</span>
            </span>
          </Link>
          <HotelMenuSetup
            slug={model.slug}
            currency={model.currency}
            initial={model.initial}
          />
          <FbModifierGroupsSetup
            slug={model.slug}
            tenantId={tenant.id}
            currency={model.currency}
            outlets={model.initial.outlets}
            categories={model.initial.categories}
            items={model.initial.items}
            initialGroups={model.initial.modifierGroups}
            initialLinks={model.initial.modifierLinks}
          />
          <FbBillRatesSetup
            slug={model.slug}
            currency={model.currency}
            initial={model.initial.billRates}
          />
          <FbPriceRulesSetup
            slug={model.slug}
            currency={model.currency}
            outlets={model.initial.outlets}
            categories={model.initial.categories}
            initialRules={model.initial.priceRules}
            initialTimeZone={model.initial.timeZone}
          />
          <FbCourseSetup
            slug={model.slug}
            tenantId={tenant.id}
            outlets={model.initial.outlets}
            categories={model.initial.categories}
          />
        </FbRestaurantBarShell>
      ) : (
        <p className="p-8 text-base text-slate-600">Property not found.</p>
      )}
    </HMSLayout>
  );
}
