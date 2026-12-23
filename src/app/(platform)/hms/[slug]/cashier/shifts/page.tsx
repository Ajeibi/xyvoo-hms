import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsEmptyState, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CashierSubNav } from "@/components/hms/cashier/cashier-ui";
import { ShiftPanel } from "@/components/hms/cashier/ShiftPanel";
import { ShiftsClient } from "@/components/hms/cashier/ShiftsClient";
import { loadCashierPage } from "@/lib/hms/cashier/page-data";
import { getHandover, getOpenShift, listAdjustments, mapShift, shiftFigures } from "@/lib/hms/cashier/shifts";

export const metadata: Metadata = { title: "Shifts" };

export default async function CashierShiftsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadCashierPage(slug, "cashier-shifts");
  let body = <HmsEmptyState icon={Wallet} meaning="money" title="Not available" description="Your role can't see shifts." />;
  if (page) {
    const { auth, currency, settings } = page;
    let q = auth.service.schema("hotel").from("cash_float_sessions").select("*").eq("tenant_id", auth.tenant.id).order("opened_at", { ascending: false }).limit(60);
    if (!auth.seesAll) q = q.eq("opened_by", auth.user.id);
    const [{ data }, mine, handover] = await Promise.all([q, getOpenShift(auth.service, auth.tenant.id, auth.user.id), getHandover(auth.service, auth.tenant.id)]);
    const shifts = (data ?? []).map((r) => mapShift(r as Record<string, unknown>));
    const [adjustments, figures] = await Promise.all([listAdjustments(auth.service, auth.tenant.id, shifts.map((s) => s.id)), mine ? shiftFigures(auth.service, mine) : Promise.resolve(null)]);
    body = (
      <>
        <HmsPageHeader eyebrow={page.roleLabel} meaning="money" title="Shifts" description="Open with a float, count the drawer to close. A closed shift is locked; fix mistakes with a logged correction." />
        <CashierSubNav slug={slug} sections={page.sections} />
        <ShiftPanel slug={slug} currency={currency} settings={settings} shift={figures} handover={handover} suggestedFloat={handover?.amount ?? settings.defaultOpeningFloat} cashUpHref={mine ? `/hms/${slug}/shift-cash-up/${mine.id}` : undefined} />
        <ShiftsClient slug={slug} currency={currency} shifts={shifts} adjustments={adjustments} canReview={auth.canReview} userId={auth.user.id} canCloseOthers={auth.canManage} />
      </>
    );
  }
  return (
    <HMSLayout slug={slug} requiredSection="cashier-shifts">
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
