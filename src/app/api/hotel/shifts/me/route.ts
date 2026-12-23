import { NextResponse, after } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { getOpenShift } from "@/lib/hms/cashier/shifts";
import { departmentsForRoles, isShiftDepartment, SHIFT_DEPARTMENTS, type ShiftDepartment } from "@/lib/hms/shifts/departments";
import { autoCloseDutyShifts, endDutyShift, getOpenDutyShift, markHandoverNotesRead, shiftLabel, startDutyShift, tillSessionOpen, unreadHandoverNotes } from "@/lib/hms/shifts/duty";
import { loadShiftSettings } from "@/lib/hms/shifts/money-shift";
import { listDepartmentNotes } from "@/lib/hms/shifts/handover";
import { alertMissingStaff } from "@/lib/hms/hr/hr-time";
import { rateLimitShared } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * The signed-in (or PIN-switched) person's shift.
 * GET  /api/hotel/shifts/me?slug=                    who, their departments and modes, the open shift, unread handover notes
 * POST /api/hotel/shifts/me  { slug, action: "start", department }
 *                            { slug, action: "end", note? }
 *                            { slug, action: "read-notes", shiftIds }
 */

async function load(slug: string | null) {
  const auth = await requireHotelApiMember(slug ?? "");
  if ("error" in auth) return { failure: NextResponse.json({ error: auth.error }, { status: auth.status }) } as const;
  return { auth } as const;
}

type Auth = Exclude<Awaited<ReturnType<typeof requireHotelApiMember>>, { error: unknown }>;

async function state(auth: Auth, slug: string) {
  const tenantId = auth.tenant.id;
  const full = hasFullHotelAccess(auth.role, auth.departmentRole);
  const settings = await loadShiftSettings(auth.service, tenantId);
  // A shift left open past the hotel's hours ends itself when its owner next opens the app (unless it holds a drawer).
  const swept = await autoCloseDutyShifts(auth.service, tenantId, { userId: auth.user.id });
  const own = new Set<ShiftDepartment>(departmentsForRoles(auth.departmentRoles));
  const departments = SHIFT_DEPARTMENTS.filter((d) => (full || own.has(d.key)) && settings.departmentModes[d.key] !== "off").map((d) => ({
    key: d.key,
    label: d.label,
    money: d.money,
    mode: settings.departmentModes[d.key],
    // Admins cover any department but are never pushed to start a shift.
    own: own.has(d.key),
    moneyPath: d.moneyPath?.(slug) ?? null,
    sharedDrawer: d.key === "frontdesk" && settings.sharedDeskDrawer,
  }));
  const [shift, drawer] = await Promise.all([getOpenDutyShift(auth.service, tenantId, auth.user.id), getOpenShift(auth.service, tenantId, auth.user.id)]);
  const [notes, boardNotes] = shift
    ? await Promise.all([
        unreadHandoverNotes(auth.service, tenantId, auth.user.id, shift.department),
        // The department's open handover notes (Shifts and the front desk board), still to deal with.
        shift.department === "outlet" ? Promise.resolve([]) : listDepartmentNotes(auth.service, tenantId, { departments: [shift.department], openOnly: true, sinceDays: 3, limit: 10 }),
      ])
    : [[], []];
  // A shift holding an F&B or point-of-sale till ends when the till is counted and closed.
  const tillOpen = shift?.tillSessionId ? await tillSessionOpen(auth.service, tenantId, shift) : false;
  const tillPath = !shift?.tillSessionId
    ? null
    : shift.department === "outlet" && shift.outletId
      ? `/hms/${slug}/outlets/${shift.outletId}/till`
      : `/hms/${slug}/restaurant-bar/cash-up`;
  return {
    person: { id: auth.user.id, name: auth.actor.name },
    isAdmin: full,
    departments,
    shift,
    drawerOpen: Boolean(drawer),
    drawerOpenedAt: drawer?.opened_at ?? null,
    tillOpen,
    tillPath,
    shiftLabel: shift ? shiftLabel(shift.department) : null,
    notes,
    boardNotes,
    autoClosed: swept.closed.length > 0,
  };
}

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  const r = await load(slug);
  if ("failure" in r) return r.failure;
  // Anyone on the rota who hasn't started 15 minutes in: checked at most every 5 minutes per hotel, after the reply.
  const tenantId = r.auth.tenant.id;
  after(async () => {
    const gate = await rateLimitShared(`hr-late-check:${tenantId}`, 1, 5 * 60_000);
    if (gate.ok) await alertMissingStaff(createServerSupabaseClient(), tenantId).catch((e) => console.warn("[hr late check]", e));
  });
  return NextResponse.json(await state(r.auth, slug ?? ""));
}

const Body = z.discriminatedUnion("action", [
  z.object({ slug: z.string().min(1), action: z.literal("start"), department: z.string().min(1) }),
  z.object({ slug: z.string().min(1), action: z.literal("end"), note: z.string().max(1000).optional() }),
  z.object({ slug: z.string().min(1), action: z.literal("read-notes"), shiftIds: z.array(z.string().uuid()).max(20) }),
]);

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the details and try again." }, { status: 400 });
  const body = parsed.data;
  const r = await load(body.slug);
  if ("failure" in r) return r.failure;
  const { auth } = r;
  const tenantId = auth.tenant.id;

  if (body.action === "start") {
    if (!isShiftDepartment(body.department)) return NextResponse.json({ error: "That department doesn't work in shifts." }, { status: 400 });
    const full = hasFullHotelAccess(auth.role, auth.departmentRole);
    if (!full && !departmentsForRoles(auth.departmentRoles).includes(body.department)) {
      return NextResponse.json({ error: "You don't work in that department." }, { status: 403 });
    }
    const started = await startDutyShift(auth.service, { tenantId, userId: auth.user.id, userName: auth.actor.name, department: body.department });
    if (!started.ok) return NextResponse.json({ error: started.error, code: started.code }, { status: started.status });
  } else if (body.action === "end") {
    const shift = await getOpenDutyShift(auth.service, tenantId, auth.user.id);
    if (!shift) return NextResponse.json({ error: "You're not on shift." }, { status: 409 });
    const ended = await endDutyShift(auth.service, { tenantId, shift, by: { userId: auth.user.id, name: auth.actor.name }, note: body.note });
    if (!ended.ok) return NextResponse.json({ error: ended.error, code: ended.code }, { status: ended.status });
  } else {
    await markHandoverNotesRead(auth.service, tenantId, auth.user.id, body.shiftIds);
  }
  return NextResponse.json(await state(auth, body.slug));
}
