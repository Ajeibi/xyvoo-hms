import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { ShiftPanel } from "@/components/hms/cashier/ShiftPanel";
import { ShiftsClient } from "@/components/hms/cashier/ShiftsClient";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { getHandover, getOpenShift, listAdjustments, mapShift, shiftFigures } from "@/lib/hms/cashier/shifts";

export const metadata: Metadata = { title: "My shift" };

/** The events team's money shift: the same drawer, count and cash-up sheet as the cashier's. */
export default async function EventsShiftPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, ["events", "cashier-shifts"]);
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't take payments for events." />;
  if (page) {
    const { auth, currency, settings } = page;
    let q = auth.service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", auth.tenant.id).order("opened_at", { ascending: false }).limit(40);
    if (!auth.seesAll) q = q.eq("opened_by", auth.user.id);
    const [{ data }, mine, handover] = await Promise.all([q, getOpenShift(auth.service, auth.tenant.id, auth.user.id), getHandover(auth.service, auth.tenant.id, { desk: false })]);
    const shifts = (data ?? []).map((r) => mapShift(r as Record<string, unknown>));
    const [adjustments, figures] = await Promise.all([listAdjustments(auth.service, auth.tenant.id, shifts.map((s) => s.id)), mine ? shiftFigures(auth.service, mine) : Promise.resolve(null)]);
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="My shift" description="Open your shift with the float in the drawer before you take any payment. Count the drawer to close; a closed shift is locked and can be printed as a cash-up sheet." />
        <ShiftPanel slug={slug} currency={currency} settings={settings} shift={figures} handover={handover} suggestedFloat={handover?.amount ?? settings.defaultOpeningFloat} place="events" cashUpHref={mine ? `/hms/${slug}/shift-cash-up/${mine.id}` : undefined} />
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
