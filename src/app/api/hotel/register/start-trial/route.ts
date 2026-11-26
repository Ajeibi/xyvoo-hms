import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requestIp, writePlatformAudit } from "@/lib/platform/staff";
import { BillingSchema, apiError, assertHotelScope, requireOnboardingStaff, validationError } from "../_lib";

export async function POST(req: Request) {
  try {
    const gate = await requireOnboardingStaff();
    if ("response" in gate) return gate.response;
    const parsed = BillingSchema.parse(await req.json());
    await assertHotelScope(parsed.tenant_id);

    const supabase = createServerSupabaseClient();
    const now = new Date();
    const trialEnds = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    const { data: membership, error: membershipError } = await supabase
      .schema("hotel")
      .from("memberships")
      .select("user_id")
      .eq("tenant_id", parsed.tenant_id)
      .eq("role", "owner")
      .limit(1)
      .maybeSingle();

    if (membershipError || !membership) return apiError("Owner membership not found.");

    const { error: profileError } = await supabase
      .schema("hotel")
      .from("profiles")
      .update({
        trial_starts_at: now.toISOString(),
        trial_ends_at: trialEnds.toISOString(),
      })
      .eq("tenant_id", parsed.tenant_id)
      .eq("user_id", membership.user_id);

    if (profileError) return apiError("Unable to start trial.");

    // Keep the hotel details saved at step one; add the plan and who onboarded it.
    const { data: session } = await supabase
      .schema("hotel")
      .from("registration_sessions")
      .select("metadata, contact_email")
      .eq("tenant_id", parsed.tenant_id)
      .maybeSingle();
    const metadata: Record<string, unknown> = {
      ...((session?.metadata as Record<string, unknown> | null) ?? {}),
      billing_plan: parsed.plan,
      onboarded_by: gate.staff.userId,
      onboarded_by_email: gate.staff.email,
    };

    await supabase
      .schema("hotel")
      .from("registration_sessions")
      .update({ step: "trial_started", metadata })
      .eq("tenant_id", parsed.tenant_id);

    await writePlatformAudit({
      actor: gate.staff,
      action: "hotel_onboarded",
      tenantId: parsed.tenant_id,
      entityType: "tenant",
      entityId: parsed.tenant_id,
      after: { hotel_name: metadata.hotel_name ?? null, contact_email: session?.contact_email ?? null, plan: parsed.plan },
      ip: requestIp(req),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return validationError(error);
  }
}
