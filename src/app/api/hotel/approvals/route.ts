import { after, NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { recordAudit } from "@/lib/hms/audit";
import { approvePurchaseOrder, rejectPurchaseOrder } from "@/lib/hms/procurement-orders";
import { approveVendorBill, getApAccountId, rejectVendorBill } from "@/lib/hms/vendor-bills";
import { cleanLimits, LIMIT_KINDS } from "@/lib/hms/manager/rules";
import { sweepNowAndThen } from "@/lib/hms/manager/department-reports";
import { decideSpend, withdrawSpend } from "@/lib/hms/manager/execute";
import { countWaiting, isManager } from "@/lib/hms/manager/spend";

/**
 * GET  /api/hotel/approvals?slug=   how many things wait for the general manager (the header chip)
 * POST /api/hotel/approvals         { action: decide | withdraw | settings }
 */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isManager(auth)) return NextResponse.json({ waiting: 0 });
  // The daily timer can be hours away; a manager at work is enough to send the reports whose hour has come.
  after(() => sweepNowAndThen(auth.service, auth.tenant.id));
  return NextResponse.json({ waiting: await countWaiting(auth.service, auth.tenant.id) });
}

const slug = z.string().min(1);
const Body = z.discriminatedUnion("action", [
  z.object({ slug, action: z.literal("decide"), type: z.enum(["spend", "purchase_order", "vendor_bill"]), id: z.string().uuid(), approve: z.boolean(), note: z.string().trim().max(300).optional() }),
  z.object({ slug, action: z.literal("withdraw"), id: z.string().uuid() }),
  z.object({ slug, action: z.literal("settings"), limits: z.partialRecord(z.enum(LIMIT_KINDS), z.number().min(0).max(1_000_000_000_000)), reportHour: z.number().int().min(0).max(23) }),
]);

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
  const body = parsed.data;
  try {
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const tenantId = auth.tenant.id;
    const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

    if (body.action === "withdraw") {
      const r = await withdrawSpend(auth, body.id);
      return r.error ? fail(r.error, 409) : NextResponse.json({ ok: true });
    }

    if (!isManager(auth)) return fail("Only the general manager or the owner can do this.", 403);

    if (body.action === "settings") {
      const limits = cleanLimits(body.limits);
      const { error } = await auth.service
        .schema("hotel")
        .from("manager_settings")
        .upsert({ tenant_id: tenantId, limits, report_hour: body.reportHour, updated_by: auth.user.id, updated_at: new Date().toISOString() });
      if (error) return fail("Couldn't save. Try again.", 500);
      await recordAudit(auth.service, { tenantId, action: "approval_limits_changed", entityType: "manager_settings", entityId: tenantId, after: { limits, reportHour: body.reportHour } });
      return NextResponse.json({ ok: true });
    }

    const note = body.note || null;
    if (!body.approve && !note) return fail("Say why you are refusing it, so they know what to change.");
    if (body.type === "spend") {
      const r = await decideSpend(auth, body.id, body.approve, note);
      return r.error ? fail(r.error, r.status) : NextResponse.json({ ok: true });
    }
    if (body.type === "purchase_order") {
      const r = body.approve
        ? await approvePurchaseOrder(auth.service, tenantId, body.id, auth.user.id, { membershipRole: auth.role, departmentRole: auth.departmentRole })
        : await rejectPurchaseOrder(auth.service, tenantId, body.id, auth.user.id, note!);
      return r.error ? fail(r.error) : NextResponse.json({ ok: true });
    }
    if (!body.approve) {
      const r = await rejectVendorBill(auth.service, { tenantId, billId: body.id, rejectedBy: auth.user.id, reason: note! });
      return r.ok ? NextResponse.json({ ok: true }) : fail(r.error);
    }
    const apAccountId = await getApAccountId(auth.service, tenantId);
    if (!apAccountId) return fail("Accounts Payable (2000) is missing from the chart of accounts.", 503);
    const r = await approveVendorBill(auth.service, { tenantId, billId: body.id, approvedBy: auth.user.id, apAccountId });
    return r.ok ? NextResponse.json({ ok: true }) : fail(r.error);
  } catch (e) {
    console.error("[approvals POST]", e);
    return NextResponse.json({ error: "Something went wrong. Check the list before trying again." }, { status: 500 });
  }
}
