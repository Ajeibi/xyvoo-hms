import { getHmsAccessContext } from "@/lib/hms/access";
import { cashierContext, isFailure, requireCashier, type CashierAuth } from "@/lib/hms/cashier/auth";
import type { HmsSectionKey } from "@/lib/hms/department-access";
import type { CashierSettings } from "@/lib/hms/cashier/settings";

/** What every Cashier page needs on the server: the signed-in cashier, the hotel's currency and settings, the sections their role holds. */
export type CashierPageData = {
  auth: CashierAuth;
  currency: string;
  hotelName: string;
  settings: CashierSettings;
  sections: string[];
  roleLabel: string;
};

/** Null when the person can't use this part of the Cashier (HMSLayout has already redirected them; this guards the data). */
export async function loadCashierPage(slug: string, section: HmsSectionKey | HmsSectionKey[]): Promise<CashierPageData | null> {
  const auth = await requireCashier(slug, section);
  if (isFailure(auth)) return null;
  const [ctx, access] = await Promise.all([cashierContext(auth), getHmsAccessContext(slug)]);
  return { auth, currency: ctx.currency, hotelName: ctx.hotelName, settings: ctx.settings, sections: access.allowedSections, roleLabel: access.roleLabel };
}
