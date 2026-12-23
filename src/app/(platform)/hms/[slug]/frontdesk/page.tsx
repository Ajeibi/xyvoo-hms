import type { Metadata } from "next";
import HMSLayout from "@/components/hms/HMSLayout";
import { FrontDeskAreaView } from "@/components/hms/frontdesk/FrontDeskAreaView";
import { RoomOrdersWaitingBanner } from "@/components/hms/frontdesk/RoomOrdersWaitingBanner";
import { MyDrawerTile } from "@/components/hms/shifts/MyDrawerTile";
import { getHotelTenantBySlug, getTenantRoomCount } from "@/lib/hms/data";
import { getFrontDeskBoardData } from "@/lib/hms/front-desk-board";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";

export const metadata: Metadata = {
  title: "Front Desk",
};

export default async function FrontDeskPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const tenant = await getHotelTenantBySlug(slug);
  const roomCount = tenant ? await getTenantRoomCount(tenant.id) : 0;
  const roomTypes = normalizeRoomTypes(tenant?.room_types);
  const pricingSetup = normalizePricingSetup(tenant?.pricing_setup);
  const boardData = await getFrontDeskBoardData({
    tenantId: tenant?.id ?? null,
    floorPlanRaw: tenant?.floor_plan,
    roomTypes,
    currency: pricingSetup.currency,
  });

  return (
    <HMSLayout slug={slug} requiredSection="frontdesk">
      <div className="space-y-3 px-3 pt-3 empty:hidden sm:px-6 sm:pt-6">
        <MyDrawerTile slug={slug} />
        <RoomOrdersWaitingBanner slug={slug} />
      </div>
      <FrontDeskAreaView
        slug={slug}
        area="overview"
        inventoryRoomCount={roomCount}
        boardData={boardData}
      />
    </HMSLayout>
  );
}
