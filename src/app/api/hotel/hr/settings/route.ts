import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { authHr, fail, isFailure } from "@/lib/hms/hr/hr-api";
import { addHoliday, addNigeriaHolidays, removeHoliday } from "@/lib/hms/hr/hr-holidays";
import { getHrSettings, rotateKioskToken, saveHrSettings, saveLeaveType, setAccessGrant } from "@/lib/hms/hr/hr-settings";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { changedSince, changedSinceRefusal, pickFields } from "@/lib/hms/offline-clash";

const code = z.string().trim().regex(/^[0-9A-Za-z.-]{2,12}$/);

const Body = z.discriminatedUnion("action", [
  // May wait on a device (OF-9): changed by someone else since, both versions go to Needs attention.
  offlineMetaSchema.extend({
    slug: z.string().min(1),
    action: z.literal("settings"),
    departments: z.array(z.string().trim().min(1).max(60)).min(1).max(40).optional(),
    weekStartsOn: z.number().int().min(0).max(6).optional(),
    minRestHours: z.number().min(0).max(24).optional(),
    maxWeeklyHours: z.number().min(1).max(120).optional(),
    lateGraceMinutes: z.number().int().min(0).max(120).optional(),
    overtimeAfterWeeklyHours: z.number().min(1).max(120).optional(),
    overtimeMultiplier: z.number().min(1).max(5).optional(),
    kioskEnabled: z.boolean().optional(),
    kioskSelfService: z.boolean().optional(),
    kioskPhoto: z.boolean().optional(),
    pensionEnabled: z.boolean().optional(),
    nsitfEnabled: z.boolean().optional(),
    itfEnabled: z.boolean().optional(),
    payDay: z.number().int().min(1).max(31).optional(),
    expenseAccountCode: code.optional(),
    payeAccountCode: code.optional(),
    statutoryAccountCode: code.optional(),
    netPayAccountCode: code.optional(),
    bankAccountCode: code.optional(),
  }),
  z.object({ slug: z.string().min(1), action: z.literal("kiosk_link") }),
  z.object({
    slug: z.string().min(1),
    action: z.literal("leave_type"),
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(60),
    paid: z.boolean(),
    daysPerYear: z.number().min(0).max(366),
    carryOverMax: z.number().min(0).max(366),
    countsAgainstBalance: z.boolean(),
    active: z.boolean(),
  }),
  z.object({ slug: z.string().min(1), action: z.literal("grant"), userId: z.string().uuid(), granted: z.boolean() }),
  z.object({ slug: z.string().min(1), action: z.literal("holiday_add"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string().trim().min(1).max(80) }),
  z.object({ slug: z.string().min(1), action: z.literal("holiday_remove"), id: z.string().uuid() }),
  z.object({ slug: z.string().min(1), action: z.literal("holiday_defaults"), year: z.number().int().min(2020).max(2100) }),
]);

export async function PATCH(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("Some settings aren't valid. Check them and try again.");
  const body = parsed.data;
  const a = await authHr(body.slug);
  if (isFailure(a)) return a;
  const { auth, actor } = a;
  const tenantId = auth.tenant.id;

  switch (body.action) {
    case "settings": {
      const { slug: _s, action: _a, clientRef: _c, offlineAt: _o, clockSkewMs: _k, deviceId: _d, baseVersion: _b, sentTo: _t, approvalId: _p, offlinePin: _n, actingAs: _g, ...patch } = body;
      void [_s, _a, _c, _o, _k, _d, _b, _t, _p, _n, _g];
      const out = await runOfflineAction({
        service: auth.service,
        tenantId,
        userId: auth.user.id,
        kind: "settings-hr",
        endpoint: "/api/hotel/hr/settings",
        method: "PATCH",
        meta: body,
        handler: async (ctx) => {
          if (ctx.baseVersion) {
            const now = await getHrSettings(auth.service, tenantId);
            if (changedSince(ctx.baseVersion, now.updatedAt)) {
              const current = pickFields(now as unknown as Record<string, unknown>, Object.keys(patch));
              return changedSinceRefusal("The HR settings", current, { type: "hr_settings", ref: tenantId });
            }
          }
          const r = await saveHrSettings(auth.service, tenantId, patch);
          if (r.error) return { refused: r.error, status: 400 };
          await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.settings.updated", entityType: "hr_settings", after: patch });
          return { ok: true, entityType: "hr_settings", entityId: tenantId };
        },
      });
      return NextResponse.json(out.body, { status: out.status });
    }
    case "kiosk_link": {
      const r = await rotateKioskToken(auth.service, tenantId);
      if (r.error || !r.token) return fail(r.error ?? "Couldn't make the link.");
      await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.kiosk.link_rotated", entityType: "hr_settings" });
      return NextResponse.json({ token: r.token });
    }
    case "leave_type": {
      const { slug: _s, action: _a, ...input } = body;
      void _s;
      void _a;
      const r = await saveLeaveType(auth.service, tenantId, input);
      if (r.error) return fail(r.error);
      await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.leave_type.saved", entityType: "hr_leave_type", entityId: input.id ?? null, after: input });
      return NextResponse.json({ ok: true });
    }
    case "grant": {
      // Only the owner decides who sees pay and personal details.
      if (!a.isOwner) return fail("Only the hotel's owner can choose who sees pay and personal details.", 403);
      if (body.userId === actor.userId) return fail("The owner can always see them.");
      const r = await setAccessGrant(auth.service, tenantId, body.userId, body.granted, actor.userId);
      if (r.error) return fail(r.error);
      await writeAuditLog({
        tenantId,
        actorUserId: actor.userId,
        action: body.granted ? "hr.private_access.granted" : "hr.private_access.removed",
        entityType: "hr_access_grant",
        entityId: body.userId,
      });
      return NextResponse.json({ ok: true });
    }
    case "holiday_add": {
      const r = await addHoliday(auth.service, tenantId, body.date, body.name);
      if (r.error) return fail(r.error);
      await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.holiday.added", entityType: "hr_public_holiday", after: { date: body.date, name: body.name } });
      return NextResponse.json({ ok: true });
    }
    case "holiday_remove": {
      const r = await removeHoliday(auth.service, tenantId, body.id);
      if (r.error) return fail(r.error);
      await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.holiday.removed", entityType: "hr_public_holiday", entityId: body.id });
      return NextResponse.json({ ok: true });
    }
    case "holiday_defaults": {
      const r = await addNigeriaHolidays(auth.service, tenantId, body.year);
      if (r.error) return fail(r.error);
      await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "hr.holiday.defaults_added", entityType: "hr_public_holiday", after: { year: body.year, added: r.added } });
      return NextResponse.json({ added: r.added });
    }
  }
}
