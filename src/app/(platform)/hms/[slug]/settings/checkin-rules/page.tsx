import type { Metadata } from "next";
import { redirect } from "next/navigation";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { CheckInRulesSettings } from "@/components/hms/settings/CheckInRulesSettings";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { DEFAULT_CHECKIN_RULES, loadCheckInRules } from "@/lib/hms/checkin-rules";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Check-in & payment rules" };

/** Settings > Check-in & payment rules: which guest details every check-in must have. Owner and admin only. */
export default async function CheckInRulesSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (access.userId && !access.isOwnerOrAdmin) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const stored = tenant ? await loadCheckInRules(createServerSupabaseClient(), tenant.id) : null;

  return (
    <HMSLayout slug={slug} requiredSection="settings">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow="Settings"
          meaning="guests"
          title="Check-in & payment rules"
          description="Choose which guest details your hotel needs before anyone is checked in. The same rules apply at the desk, on the arrivals list, on the offline desk and when guests check in online."
        />
        <CheckInRulesSettings
          slug={slug}
          initial={stored ? { fields: stored.fields, foreignRequired: stored.foreignRequired } : DEFAULT_CHECKIN_RULES}
          saved={stored?.saved ?? false}
          updatedAt={stored?.updatedAt ?? null}
          tableReady={stored?.tableReady ?? false}
        />
      </HmsPage>
    </HMSLayout>
  );
}
