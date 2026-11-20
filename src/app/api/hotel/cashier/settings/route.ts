import { NextResponse } from "next/server";
import { z } from "zod";
import { cashierContext, isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { saveCashierSettings } from "@/lib/hms/cashier/settings";
import { recordAudit } from "@/lib/hms/audit";

/** GET/PUT /api/hotel/cashier/settings — a head of department, admin or owner only. */
export async function GET(req: Request) {
  const auth = await requireCashier(new URL(req.url).searchParams.get("slug"), "cashier-settings");
  if (isFailure(auth)) return auth;
  const ctx = await cashierContext(auth);
  return NextResponse.json({ settings: ctx.settings, currency: ctx.currency, canEdit: auth.canManage });
}

const Body = z.object({
  slug: z.string().min(1),
  defaultOpeningFloat: z.coerce.number().min(0).max(1_000_000_000),
  varianceTolerance: z.coerce.number().min(0).max(1_000_000_000),
  denominations: z.array(z.coerce.number().positive().max(1_000_000)).min(1).max(20),
  paymentMethods: z.object({ cash: z.boolean(), pos: z.boolean(), transfer: z.boolean() }),
  dropRequired: z.boolean(),
  dropLimit: z.coerce.number().positive().nullable(),
  receiptPrefix: z.string().min(1).max(8),
  receiptFooter: z.string().max(300),
  closeNeedsSecondApprover: z.boolean(),
});

export async function PUT(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, "cashier-settings");
    if (isFailure(auth)) return auth;
    if (!auth.canManage) return NextResponse.json({ error: "Only the head of the Cashier department, an admin or the owner can change these settings." }, { status: 403 });
    const body = Body.parse(raw);
    const ctx = await cashierContext(auth);
    const r = await saveCashierSettings(auth.service, auth.tenant.id, auth.user.id, body, ctx.currency);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "cashier_settings_saved", entityType: "cashier_settings", entityId: auth.tenant.id, before: { ...ctx.settings }, after: { ...r.settings } });
    return NextResponse.json({ ok: true, settings: r.settings });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier settings PUT]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
