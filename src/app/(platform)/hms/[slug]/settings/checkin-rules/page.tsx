import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CheckInRulesSettings } from "@/components/hms/settings/CheckInRulesSettings";
import { CheckInPaymentSettings } from "@/components/hms/settings/CheckInPaymentSettings";
import { PaymentConfirmationSettings } from "@/components/hms/settings/PaymentConfirmationSettings";
import { loadPaymentConfirmationRules } from "@/lib/hms/payment-confirmation";
import { DEFAULT_PAYMENT_CONFIRMATION_RULES } from "@/lib/hms/payment-confirmation-shared";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { DEFAULT_FB_TIME_ZONE } from "@/lib/hms/fb-price-rules";
import { DEFAULT_CHECKIN_PAYMENT_RULES, DEFAULT_CHECKIN_RULES, loadCheckInPaymentRules, loadCheckInRules } from "@/lib/hms/checkin-rules";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Check-in & payment rules" };

/** Settings > Check-in & payment rules: which guest details every check-in must have, and what must be paid first. Owner and admin only. */
export default async function CheckInRulesSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.isOwnerOrAdmin) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const db = createServerSupabaseClient();
  const [stored, payment, confirm, timeZone] = tenant
    ? await Promise.all([loadCheckInRules(db, tenant.id), loadCheckInPaymentRules(db, tenant.id), loadPaymentConfirmationRules(db, tenant.id), getHotelTimeZone(db, tenant.id)])
    : [null, null, null, DEFAULT_FB_TIME_ZONE];

  return (
    <HMSLayout slug={slug} requiredSection="settings">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Settings"
          meaning="guests"
          title="Check-in & payment rules"
          description="Choose which guest details your hotel needs before anyone is checked in, and what they must have paid. The same rules apply at the desk, on the arrivals list and on the offline desk; the details also apply when guests check in online."
        />
        <CheckInRulesSettings
          slug={slug}
          initial={stored ? { fields: stored.fields, foreignRequired: stored.foreignRequired } : DEFAULT_CHECKIN_RULES}
          saved={stored?.saved ?? false}
          updatedAt={stored?.updatedAt ?? null}
          tableReady={stored?.tableReady ?? false}
          timeZone={timeZone}
        />
        <div className="mt-6">
          <CheckInPaymentSettings
            slug={slug}
            initial={payment ? (({ columnsReady: _c, ...r }) => r)(payment) : DEFAULT_CHECKIN_PAYMENT_RULES}
            columnsReady={payment?.columnsReady ?? false}
          />
        </div>
        <div className="mt-6">
          <PaymentConfirmationSettings
            slug={slug}
            initial={confirm?.ready ? (({ ready: _r, ...r }) => r)(confirm) : DEFAULT_PAYMENT_CONFIRMATION_RULES}
            ready={confirm?.ready ?? false}
          />
        </div>
      </HmsPage>
    </HMSLayout>
  );
}
