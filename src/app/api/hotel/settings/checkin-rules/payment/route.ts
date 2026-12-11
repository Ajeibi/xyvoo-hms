import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import {
  DUE_KINDS,
  OVERRIDE_ROLES,
  loadCheckInPaymentRules,
  loadCheckInRules,
  saveCheckInPaymentRules,
  saveCheckInRules,
} from "@/lib/hms/checkin-rules";

/*
 * Settings > Check-in & payment rules > Payment at check-in (CP-6). Owner and admin only.
 * Saving writes one audit entry with the rule before and after.
 */

const PaymentSchema = z.object({
  slug: z.string().min(1),
  dueKind: z.enum(DUE_KINDS),
  dueValue: z.number().min(0).max(1_000_000_000),
  countBookingDeposits: z.boolean(),
  companyBilledExempt: z.boolean(),
  overrideRoles: z.array(z.enum(OVERRIDE_ROLES)).max(OVERRIDE_ROLES.length),
  overrideReasonRequired: z.boolean(),
});

const isAdmin = (role: string | null | undefined) => role === "owner" || role === "admin";

export async function PUT(req: Request) {
  try {
    const body = PaymentSchema.parse(await req.json());
    if (body.dueKind === "percent" && body.dueValue > 100) return NextResponse.json({ error: "A share of the stay can't be more than 100%." }, { status: 400 });
    if ((body.dueKind === "fixed" || body.dueKind === "percent") && !(body.dueValue > 0)) {
      return NextResponse.json({ error: "Enter how much must be paid." }, { status: 400 });
    }
    const auth = await requireHotelApiSection(body.slug, ["settings"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdmin(auth.role)) return NextResponse.json({ error: "Only the owner or an admin can change these rules." }, { status: 403 });

    const before = await loadCheckInPaymentRules(auth.service, auth.tenant.id);
    if (!before.columnsReady) {
      return NextResponse.json({ error: "Payment at check-in can't be saved yet: the database update for it hasn't been run." }, { status: 503 });
    }
    // The payment rule lives on the hotel's check-in rules row; make it if the hotel has none yet.
    const form = await loadCheckInRules(auth.service, auth.tenant.id);
    if (!form.saved) {
      const made = await saveCheckInRules(auth.service, auth.tenant.id, form, auth.user.id);
      if (!made.ok) return NextResponse.json({ error: "Could not save the rule. Try again." }, { status: 500 });
    }
    const { slug: _slug, ...rules } = body;
    void _slug;
    const saved = await saveCheckInPaymentRules(auth.service, auth.tenant.id, rules, auth.user.id);
    if (!saved.ok) return NextResponse.json({ error: "Could not save the rule. Try again." }, { status: 500 });

    const { columnsReady: _ready, ...was } = before;
    void _ready;
    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "checkin_payment_rules_updated",
      entityType: "tenant",
      entityId: auth.tenant.id,
      before: was,
      after: saved.rules,
    });
    return NextResponse.json({ ok: true, rules: saved.rules });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the rule." }, { status: 400 });
    console.error("[checkin-rules payment PUT]", e);
    return NextResponse.json({ error: "Could not save the rule." }, { status: 500 });
  }
}
