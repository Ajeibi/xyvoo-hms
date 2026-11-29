import { redirect } from "next/navigation";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { canManageOutlet, outletForPage } from "@/lib/hms/outlet-access";
import { outletHomePath } from "@/lib/hms/outlet-keys";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";

/**
 * What every shop / service outlet page needs: the outlet the person may open (else they go home), whether they
 * manage it, and the hotel's currency. A Bar / food outlet has no stock pages of its own and goes to its overview.
 */
export async function loadRetailOutletPage(slug: string, outletId: string) {
  const access = await getHmsAccessContext(slug);
  const tenant = await getHotelTenantBySlug(slug);
  const outlet = tenant ? await outletForPage(access, tenant.id, outletId) : null;
  if (!outlet || !tenant) redirect(access.homePath);
  if (outlet.template === "fnb") redirect(outletHomePath(slug, outlet.id));
  return {
    access,
    tenant,
    outlet,
    canManage: canManageOutlet(access),
    paused: outlet.status === "paused",
    currency: normalizePricingSetup(tenant.pricing_setup).currency,
  };
}
