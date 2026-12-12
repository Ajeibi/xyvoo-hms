import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { loadPaymentConfirmationRules, savePaymentConfirmationRules } from "@/lib/hms/payment-confirmation";
import { normalizePaymentConfirmationRules, paymentConfirmationSettingsSchema, type PaymentConfirmationRules } from "@/lib/hms/payment-confirmation-shared";

/*
 * Settings > Check-in & payment rules > Payment confirmation (CP-11). Owner and admin only.
 * Saving writes one audit entry with the rules before and after.
 */

const isAdmin = (role: string | null | undefined) => role === "owner" || role === "admin";

export async function PUT(req: Request) {
  try {
    const body = paymentConfirmationSettingsSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ["settings"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdmin(auth.role)) return NextResponse.json({ error: "Only the owner or an admin can change these rules." }, { status: 403 });

    const before = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
    if (!before.ready) {
      return NextResponse.json({ error: "Payment confirmation can't be saved yet: the database update for it hasn't been run." }, { status: 503 });
    }
    // Through the same clean-up as loading, so what is saved is what will be read back.
    const rules: PaymentConfirmationRules = normalizePaymentConfirmationRules(
      {
        fallback_mode: body.fallbackMode,
        fallback_after_minutes: body.fallbackAfterMinutes,
        accounting_hours_start: body.accountingHours?.start ?? null,
        accounting_hours_end: body.accountingHours?.end ?? null,
        fallback_roles: body.fallbackRoles,
        confirmer_roles: body.confirmerRoles,
        confirmer_user_ids: body.confirmerUserIds,
        reject_blocks_checkout: body.rejectBlocksCheckout,
      },
      Object.entries(body.modes).map(([key, mode]) => {
        const [method, place] = key.split("@");
        return { method: method ?? "", place: place ?? "", mode };
      }),
    );
    const saved = await savePaymentConfirmationRules(auth.service, auth.tenant.id, auth.user.id, rules);
    if (!saved.ok) return NextResponse.json({ error: "Could not save the rules. Try again." }, { status: 500 });

    const { ready: _ready, ...was } = before;
    void _ready;
    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "payment_confirmation_rules_updated",
      entityType: "tenant",
      entityId: auth.tenant.id,
      before: was,
      after: rules,
    });
    return NextResponse.json({ ok: true, rules });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the rules." }, { status: 400 });
    console.error("[checkin-rules confirmation PUT]", e);
    return NextResponse.json({ error: "Could not save the rules." }, { status: 500 });
  }
}
