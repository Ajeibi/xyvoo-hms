import type { Metadata } from "next";
import Link from "next/link";
import { hmsButton } from "@/components/hms/hms-ui";
import {
  AttentionCenterCard,
  FinancialPerformanceSection,
  FloorStatusCard,
  FoodBeverageCard,
  InventoryWatchCard,
  KitchenCard,
  OccupancyStatisticsCard,
  ReservationsFrontDeskCard,
  RoomStatusCard,
} from "@/components/hms/dashboard/analytics";
import { BedDouble, CalendarDays, ChartNoAxesColumn, Users } from "lucide-react";
import HMSOverviewCards from "@/components/hms/dashboard/HMSOverviewCards";
import HMSPricingRulesCard from "@/components/hms/dashboard/HMSPricingRulesCard";
import HMSQuickLinks from "@/components/hms/dashboard/HMSQuickLinks";
import HMSWebsiteCard from "@/components/hms/dashboard/HMSWebsiteCard";
import { getHotelSite } from "@/lib/hms/site/site";
import HMSRoomsPricingCard from "@/components/hms/dashboard/HMSRoomsPricingCard";
import HMSSetupModal from "@/components/hms/HMSSetupModal";
import HMSTour from "@/components/hms/HMSTour";
import HMSLayout from "@/components/hms/HMSLayout";
import { getHotelTenantBySlug, getTenantRoomCount } from "@/lib/hms/data";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { maybeLogHotelDashboardDebug } from "@/lib/hms/hotel-debug-snapshot";
import { getFloorPlanLevelCount, normalizeFloorPlan } from "@/lib/hms/floor-plan";
import { getHotelDashboardMetrics } from "@/lib/hms/dashboard-metrics";
import {
  formatPricingAmount,
  getRoomPricingSummary,
  normalizePricingSetup,
  normalizeRoomTypes,
} from "@/lib/hms/room-pricing";
import { getDashboardSetupSummary } from "@/lib/hms/setup";
import { getDashboardTourStatus } from "@/lib/hms/tour";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { OutletsTodayCard } from "@/components/hms/outlets/OutletsTodayCard";
import { postingDate } from "@/lib/hms/business-date";
import { EventsTodayCard } from "@/components/hms/events/EventsTodayCard";
import { todayFor } from "@/lib/hms/events/bookings";
import { eventsAtAGlance } from "@/lib/hms/events/reports";
import { loadHalls } from "@/lib/hms/events/spaces";
import { systemCtx } from "@/lib/hms/events/sweep";
import { loadOutletsDay } from "@/lib/hms/outlet-reports";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default async function HMSDashboardPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const tenant = await getHotelTenantBySlug(slug);
  const signupRoomCount = tenant ? await getTenantRoomCount(tenant.id) : 0;
  const roomTypes = normalizeRoomTypes(tenant?.room_types);
  const pricingSetup = normalizePricingSetup(tenant?.pricing_setup);
  const roomPricingSummary = getRoomPricingSummary(roomTypes, signupRoomCount);
  const floorPlan = normalizeFloorPlan(tenant?.floor_plan);
  const totalFloors = getFloorPlanLevelCount(floorPlan);
  const dashboardTourStatus = await getDashboardTourStatus(slug);
  const setupSummary = await getDashboardSetupSummary(slug);
  const fbSettings =
    tenant && setupSummary.isOwnerOrAdmin
      ? await getTenantFbSettings(createServerSupabaseClient(), tenant.id)
      : null;
  const kitchenTimingSetupHref =
    setupSummary.isOwnerOrAdmin && fbSettings && !fbSettings.kitchenOverdueMinutesConfigured
      ? `/hms/${slug}/kitchen/settings`
      : null;
  // Until the hotel's website is published, owners and admins get a pointer to set it up (hidden if the site tables aren't there yet).
  // Points of sale (outlets plan, Phase 10): today's sales at each, for owners and admins.
  const outletsToday =
    tenant && setupSummary.isOwnerOrAdmin
      ? await (async () => {
          const service = createServerSupabaseClient();
          const date = await postingDate(service, tenant.id);
          return { date, rows: await loadOutletsDay(service, tenant.id, date) };
        })().catch(() => null)
      : null;
  // Halls and events, only for hotels that have a hall (hidden if the tables aren't there yet).
  const eventsGlance =
    tenant && setupSummary.isOwnerOrAdmin
      ? await (async () => {
          const service = createServerSupabaseClient();
          if (!(await loadHalls(service, tenant.id)).length) return null;
          const ctx = await systemCtx(service, tenant.id, pricingSetup.currency);
          return eventsAtAGlance(ctx, todayFor(ctx));
        })().catch(() => null)
      : null;
  const showWebsiteCard =
    tenant && setupSummary.isOwnerOrAdmin ? await getHotelSite(tenant.id).then((site) => !site?.published, () => false) : false;
  await maybeLogHotelDashboardDebug({
    slug,
    isOwnerOrAdmin: setupSummary.isOwnerOrAdmin,
    tenant,
    floorPlan,
    roomTypes,
    signupRoomCount,
    totalRoomsFromPricing: roomPricingSummary.totalRooms,
  });
  const hotelName = tenant?.display_name?.trim() || tenant?.name?.trim() || slug;
  const rateBand =
    roomPricingSummary.lowestRate !== null
      ? `${formatPricingAmount(roomPricingSummary.lowestRate, pricingSetup.currency)} - ${formatPricingAmount(roomPricingSummary.highestRate, pricingSetup.currency)}`
      : "Not configured";
  const averageRate =
    roomPricingSummary.lowestRate !== null && roomPricingSummary.highestRate !== null
      ? Math.round((roomPricingSummary.lowestRate + roomPricingSummary.highestRate) / 2)
      : null;

  const { model: analyticsModel, reservationRecordCount, inHouseGuestHeadcount } =
    await getHotelDashboardMetrics({
      tenantId: tenant?.id ?? null,
      totalRoomsFromPricing: roomPricingSummary.totalRooms,
      averageRateFromPricing: averageRate,
      currency: pricingSetup.currency,
    });

  return (
    <HMSLayout slug={slug} requiredSection="dashboard">
      <HMSTour slug={slug} initialStatus={dashboardTourStatus} />
      <HMSSetupModal
        slug={slug}
        initialTourStatus={dashboardTourStatus}
        showModal={setupSummary.showModal}
        tasks={setupSummary.tasks}
      />
      <div className="mx-auto w-full max-w-375 px-3 py-2 sm:px-8 sm:py-8">
        <HMSOverviewCards
          hotelName={hotelName}
          actionHref={`/hms/${slug}/settings#rooms-pricing-setup`}
          summaryItems={[
            {
              icon: BedDouble,
              label: "Total rooms",
              meaning: "rooms",
              value: String(roomPricingSummary.totalRooms),
              description: "Registered inventory currently on file.",
            },
            {
              icon: ChartNoAxesColumn,
              label: "Rate band",
              meaning: "money",
              value: rateBand,
              description: "Current sell range from your pricing setup.",
            },
          ]}
          metrics={[
            {
              icon: CalendarDays,
              label: "Reservations",
              meaning: "rooms",
              value: String(reservationRecordCount),
              description: "Current and upcoming reservations. Past ones move to history.",
            },
            {
              icon: Users,
              label: "Guests",
              meaning: "guests",
              value: String(inHouseGuestHeadcount),
              description: "Headcount on in-house stays (adults + children from active reservations).",
            },
          ]}
        />

        <div className="mt-6 space-y-4">
          {showWebsiteCard ? <HMSWebsiteCard slug={slug} /> : null}
          {eventsGlance ? <EventsTodayCard slug={slug} glance={eventsGlance} /> : null}
          {outletsToday?.rows.length ? <OutletsTodayCard slug={slug} date={outletsToday.date} rows={outletsToday.rows} currency={pricingSetup.currency} /> : null}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-4 shadow-sm">
            <p className="text-sm text-slate-600">
              These figures match the reports. For a day, the month or the year against last year and budget, open the manager&apos;s report.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link href={`/hms/${slug}/reports/managers`} className={hmsButton.secondary}>
                Manager&apos;s daily report
              </Link>
              <Link href={`/hms/${slug}/reports/forecast`} className={hmsButton.secondary}>
                Forecast and pace
              </Link>
              <Link href={`/hms/${slug}/reports`} className={hmsButton.secondary}>
                All reports
              </Link>
            </div>
          </div>

          <FinancialPerformanceSection
            currency={pricingSetup.currency}
            financialTrendViews={analyticsModel.financialTrendViews}
            occupancyRateToday={analyticsModel.financialBase.occupancyRate}
          />

          <div className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <ReservationsFrontDeskCard items={analyticsModel.movementItems} />
            <OccupancyStatisticsCard trend={analyticsModel.occupancyTrend} />
          </div>

          <div className="space-y-4">
            <HMSRoomsPricingCard
              slug={slug}
              roomTypes={roomTypes}
              currency={pricingSetup.currency}
              summary={roomPricingSummary}
              totalFloors={totalFloors}
            />
            <HMSPricingRulesCard pricingSetup={pricingSetup} summary={roomPricingSummary} />
          </div>

          <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-[0.9fr_1.1fr]">
            <RoomStatusCard items={analyticsModel.roomStatusItems} />
            <FloorStatusCard items={analyticsModel.floorStatusItems} />
          </div>

          <div className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-2">
            <FoodBeverageCard viewsByPeriod={analyticsModel.foodAndBeverageViews} />
            <KitchenCard
              viewsByPeriod={analyticsModel.kitchenViews}
              setupHref={kitchenTimingSetupHref}
            />
          </div>

          <div className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-[1.05fr_0.95fr]">
            <InventoryWatchCard
              summary={analyticsModel.inventorySummary}
              lowStockItems={analyticsModel.lowStockItems}
            />
            <AttentionCenterCard alerts={analyticsModel.operationalAlerts} />
          </div>
        </div>

        <HMSQuickLinks slug={slug} />
      </div>
    </HMSLayout>
  );
}
