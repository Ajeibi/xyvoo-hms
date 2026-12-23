import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { ShiftPanel } from "@/components/hms/cashier/ShiftPanel";
import { ShiftsClient } from "@/components/hms/cashier/ShiftsClient";
import { SharedDrawerSetting } from "@/components/hms/shifts/SharedDrawerSetting";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { getHandover, getOpenShift, listAdjustments, mapShift, shiftFigures } from "@/lib/hms/cashier/shifts";
import { loadShiftSettings, openDeskDrawer } from "@/lib/hms/shifts/money-shift";

export const metadata: Metadata = { title: "My shift" };

/**
 * The Front Desk's money shift: open with a float, take payments into it, count and close at the end.
 * The same engine and screens as the Cashier. With the hotel's "shared drawer at the desk" on, one
 * drawer serves the whole desk and a shift change is a handover.
 */
export default async function FrontDeskShiftPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, ["frontdesk", "cashier-shifts"]);
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't take payments at the desk." />;
  if (page) {
    const { auth, currency, settings } = page;
    const shiftSettings = await loadShiftSettings(auth.service, auth.tenant.id);
    const shared = shiftSettings.sharedDeskDrawer;
    let q = auth.service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", auth.tenant.id).order("opened_at", { ascending: false }).limit(40);
    if (!auth.seesAll) q = q.eq("opened_by", auth.user.id);
    const [{ data }, mine, handover, drawer] = await Promise.all([
      q,
      getOpenShift(auth.service, auth.tenant.id, auth.user.id),
      getHandover(auth.service, auth.tenant.id, { desk: shared }),
      shared ? openDeskDrawer(auth.service, auth.tenant.id) : Promise.resolve(null),
    ]);
    const shifts = (data ?? []).map((r) => mapShift(r as Record<string, unknown>));
    const [adjustments, figures] = await Promise.all([listAdjustments(auth.service, auth.tenant.id, shifts.map((s) => s.id)), mine ? shiftFigures(auth.service, mine) : Promise.resolve(null)]);
    const holder = !mine && drawer ? ((drawer.opened_by_name as string | null) ?? "Someone") : null;
    body = (
      <>
        <HmsPageHeader
          eyebrow={page.roleLabel}
          meaning="money"
          title="My shift"
          description="Open your shift with the float in the drawer before you take any payment. Count the drawer to close; a closed shift is locked and can be printed as a cash-up sheet."
        />
        <ShiftPanel
          slug={slug}
          currency={currency}
          settings={settings}
          shift={figures}
          handover={handover}
          suggestedFloat={handover?.amount ?? settings.defaultOpeningFloat}
          place="desk"
          sharedDeskDrawer={shared}
          deskDrawerHolder={holder}
          cashUpHref={mine ? `/hms/${slug}/shift-cash-up/${mine.id}` : undefined}
        />
        {auth.canManage ? <SharedDrawerSetting slug={slug} initial={shared} /> : null}
        <ShiftsClient slug={slug} currency={currency} shifts={shifts} adjustments={adjustments} canReview={auth.canReview} userId={auth.user.id} canCloseOthers={auth.canManage} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug}>
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
