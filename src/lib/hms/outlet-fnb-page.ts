import { redirect } from "next/navigation";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { loadFbConfig } from "@/lib/hms/fb-menu";
import { limitFbConfig } from "@/lib/hms/fb-outlet-scope";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { linkFbOutlet } from "@/lib/hms/outlet-fb-link";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * For the pages of a Bar / food point of sale (POS, Open orders, Menu, Cash-up; outlets plan, Phase 9). Checks the
 * person holds this point of sale, links its F&B outlet if it has none yet (points of sale made before Phase 9),
 * and loads the F&B set-up cut down to that one outlet. Anything else goes back home.
 */
export async function loadFnbOutletPage(slug: string, outletId: string) {
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const found = tenant ? await outletForPage(access, tenant.id, outletId) : null;
  if (!found || !tenant) redirect(access.homePath);
  if (found.template !== "fnb") redirect(outletHomePath(slug, found.id));
  const service = createServerSupabaseClient();
  const outlet = await linkFbOutlet(service, tenant.id, found);
  if (!outlet.fbOutletId) redirect(outletHomePath(slug, outlet.id));
  const fbOutletId = outlet.fbOutletId;
  const config = limitFbConfig(await loadFbConfig(service, tenant.id, { seedDefaults: false }), [fbOutletId]);
  return {
    access,
    tenant,
    outlet,
    fbOutletId,
    service,
    config,
    canManage: canManageOutlet(access),
    paused: outlet.status === "paused",
    currency: normalizePricingSetup(tenant.pricing_setup).currency,
  };
}
