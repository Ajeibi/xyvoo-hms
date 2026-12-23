import { NextResponse } from "next/server";
import { z } from "zod";
import { isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { loadShiftSettings, saveShiftSettings } from "@/lib/hms/shifts/money-shift";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { resolveModes } from "@/lib/hms/shifts/departments";

/**
 * GET   /api/hotel/shifts/settings?slug=   the hotel's shift settings
 * PATCH /api/hotel/shifts/settings         { slug, sharedDeskDrawer?, departmentModes?, autoCloseHours? }
 *   managers only; the per-department modes and auto-close hours are the admin's
 */
export async function GET(req: Request) {
  const auth = await requireCashier(new URL(req.url).searchParams.get("slug"), ["cashier-shifts", "frontdesk"]);
  if (isFailure(auth)) return auth;
  return NextResponse.json({ settings: await loadShiftSettings(auth.service, auth.tenant.id), canManage: auth.canManage });
}

const Patch = z.object({
  slug: z.string().min(1),
  sharedDeskDrawer: z.boolean().optional(),
  departmentModes: z.record(z.string(), z.enum(["required", "optional", "off"])).optional(),
  autoCloseHours: z.number().int().min(4).max(48).optional(),
});

export async function PATCH(req: Request) {
  const parsed = Patch.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the settings and try again." }, { status: 400 });
  const auth = await requireCashier(parsed.data.slug, ["cashier-shifts", "frontdesk"]);
  if (isFailure(auth)) return auth;
  if (!auth.canManage) return NextResponse.json({ error: "Only a manager can change how shifts work." }, { status: 403 });
  if ((parsed.data.departmentModes || parsed.data.autoCloseHours !== undefined) && !hasFullHotelAccess(auth.role, auth.departmentRole)) {
    return NextResponse.json({ error: "Only an owner or admin can change which departments use shifts." }, { status: 403 });
  }
  const { slug: _slug, departmentModes, ...rest } = parsed.data;
  const patch = { ...rest, ...(departmentModes ? { departmentModes: resolveModes(departmentModes) } : {}) };
  void _slug;
  const r = await saveShiftSettings(auth.service, auth.tenant.id, auth.user.id, patch);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  await writeAuditLog({ tenantId: auth.tenant.id, actorUserId: auth.user.id, action: "shift_settings.update", entityType: "shift_settings", entityId: auth.tenant.id, after: patch }).catch(() => undefined);
  return NextResponse.json({ ok: true, settings: await loadShiftSettings(auth.service, auth.tenant.id) });
}
