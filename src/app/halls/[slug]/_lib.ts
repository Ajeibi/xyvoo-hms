import { cache } from "react";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { publicHalls, type PublicHall } from "@/lib/hms/events/customer";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHotelSite } from "@/lib/hms/site/site";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export type HallsPageHotel = { slug: string; name: string; logoUrl: string | null; halls: PublicHall[] };

/** The hotel and its halls, or null (the page then answers 404): an unpublished site only answers its own staff. */
export const loadHallsPage = cache(async (slug: string): Promise<HallsPageHotel | null> => {
  if (!/^[a-z0-9-]{1,63}$/i.test(slug)) return null;
  const tenant = await getHotelTenantBySlug(slug);
  const site = tenant ? await getHotelSite(tenant.id) : null;
  if (!tenant || !site) return null;
  if (!site.published && "error" in (await requireHotelApiMember(slug))) return null;
  const halls = await publicHalls(createServerSupabaseClient(), tenant.id);
  if (!halls) return null;
  return { slug, name: tenant.display_name?.trim() || tenant.name?.trim() || "Our halls", logoUrl: tenant.logo_url ?? null, halls };
});
