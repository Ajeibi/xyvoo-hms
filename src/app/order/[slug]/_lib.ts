import { cache } from "react";
import { headers } from "next/headers";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getRoomOrderSettings, type RoomOrderWay } from "@/lib/hms/room-orders/settings";
import { HOTEL_ORDER_PREFIX, HOTEL_SITE_HOST_HEADER } from "@/lib/hms/site/constants";
import { getHotelSite } from "@/lib/hms/site/site";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export type OrderPageHotel = {
  slug: string;
  name: string;
  logoUrl: string | null;
  /** Where the ordering page lives: /order on the hotel's own address, /order/<hotel> on the platform domain. */
  basePath: string;
  enabled: boolean;
  ways: RoomOrderWay[];
  /** The hotel QR sign-in asks for the stay's 4-digit PIN too. */
  askPin: boolean;
};

/**
 * The hotel an ordering page belongs to, or null (the page then answers 404). As for the website,
 * a hotel whose site isn't published only answers its own signed-in staff.
 */
export const loadOrderPageHotel = cache(async (slug: string): Promise<OrderPageHotel | null> => {
  if (!/^[a-z0-9-]{1,63}$/i.test(slug)) return null;
  const tenant = await getHotelTenantBySlug(slug);
  const site = tenant ? await getHotelSite(tenant.id) : null;
  if (!tenant || !site) return null;
  if (!site.published && "error" in (await requireHotelApiMember(slug))) return null;

  const settings = await getRoomOrderSettings(createServerSupabaseClient(), tenant.id);
  // Set by the proxy only, when the request came in on the hotel's own address.
  const onOwnAddress = (await headers()).get(HOTEL_SITE_HOST_HEADER) === slug.toLowerCase();
  return {
    slug,
    name: tenant.display_name?.trim() || tenant.name?.trim() || "Room service",
    logoUrl: tenant.logo_url ?? null,
    basePath: onOwnAddress ? HOTEL_ORDER_PREFIX : `${HOTEL_ORDER_PREFIX}/${slug}`,
    enabled: settings.enabled && Boolean(settings.outletId),
    ways: settings.acceptWays,
    askPin: settings.askPin,
  };
});
