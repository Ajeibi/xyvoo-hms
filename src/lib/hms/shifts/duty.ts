import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAudit } from "@/lib/hms/audit";
import { sendAlert } from "@/lib/hms/alerts";
import { shiftDepartment, type ShiftDepartment } from "@/lib/hms/shifts/departments";
import { loadShiftSettings } from "@/lib/hms/shifts/money-shift";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { clockInForShift, clockOutForShift, HOURS_AFTER_ROTA_END, rotaEnds } from "@/lib/hms/shifts/hr-link";

/*
 * Duty shifts (hotel.staff_shifts): who is on, in which department, since when, and the note they left at the end.
 * One open shift per person. A money shift is a duty shift that also holds a cash drawer (cash_session_id): the drawer
 * is opened and counted with the Cashier's engine (cashier/shifts.ts), which starts and ends the duty row with it.
 */

export type DutyShift = {
  id: string;
  tenantId: string;
  userId: string;
  userName: string | null;
  department: ShiftDepartment | "outlet";
  outletId: string | null;
  startedAt: string;
  endedAt: string | null;
  endKind: "normal" | "auto_closed" | "manager_closed" | null;
  endedByName: string | null;
  handoverNote: string | null;
  cashSessionId: string | null;
  tillSessionId: string | null;
  /** The clock-in behind this shift and its rota slot, for people with an HR record. */
  hrTimeEntryId: string | null;
  hrShiftId: string | null;
  unplanned: boolean;
};

export type HandoverNote = { shiftId: string; userName: string | null; department: string; endedAt: string; note: string };

export type DutyResult = { ok: true; shift: DutyShift } | { ok: false; status: number; error: string; code?: string };

export const COUNT_DRAWER_FIRST = "Count your drawer first. Your shift ends when the drawer is counted and closed.";
export const COUNT_TILL_FIRST = "Count your till first. Your shift ends when the till is counted and closed.";
const MISSING = "Run the staff shifts migration first (20270121100000).";

/** A department's name for people; "outlet" is a point of sale's till. */
export function shiftLabel(department: string): string {
  return department === "outlet" ? "Point of sale" : (shiftDepartment(department)?.label ?? department);
}

const table = (service: SupabaseClient) => service.schema("hotel").from("staff_shifts");
const isMissingTable = (error: { code?: string; message?: string } | null) => Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /staff_shifts/.test(error.message ?? "")));

export function mapDuty(r: Record<string, unknown>): DutyShift {
  return {
    id: r.id as string,
    tenantId: r.tenant_id as string,
    userId: r.user_id as string,
    userName: (r.user_name as string | null) ?? null,
    department: r.department as DutyShift["department"],
    outletId: (r.outlet_id as string | null) ?? null,
    startedAt: r.started_at as string,
    endedAt: (r.ended_at as string | null) ?? null,
    endKind: (r.end_kind as DutyShift["endKind"]) ?? null,
    endedByName: (r.ended_by_name as string | null) ?? null,
    handoverNote: (r.handover_note as string | null) ?? null,
    cashSessionId: (r.cash_session_id as string | null) ?? null,
    tillSessionId: (r.till_session_id as string | null) ?? null,
    hrTimeEntryId: (r.hr_time_entry_id as string | null) ?? null,
    hrShiftId: (r.hr_shift_id as string | null) ?? null,
    unplanned: Boolean(r.unplanned),
  };
}

/** The person's open duty shift, or null (also null before the migration has run). */
export async function getOpenDutyShift(service: SupabaseClient, tenantId: string, userId: string): Promise<DutyShift | null> {
  const { data } = await table(service).select("*").eq("tenant_id", tenantId).eq("user_id", userId).is("ended_at", null).maybeSingle();
  return data ? mapDuty(data as Record<string, unknown>) : null;
}

/** Starting a shift is clocking in: ties the shift to its HR clock-in. Best effort, work never waits for HR. */
async function withClockIn(service: SupabaseClient, shift: DutyShift): Promise<DutyShift> {
  if (shift.hrTimeEntryId) return shift;
  try {
    const stamp = await clockInForShift(service, { tenantId: shift.tenantId, userId: shift.userId, startedAt: shift.startedAt });
    if (!stamp) return shift;
    const { data } = await table(service).update(stamp).eq("tenant_id", shift.tenantId).eq("id", shift.id).select("*").maybeSingle();
    return data ? mapDuty(data as Record<string, unknown>) : shift;
  } catch (e) {
    console.warn("[shifts] could not link the shift to HR", e);
    return shift;
  }
}

/** Why this person can't clock out yet (an open drawer or till), or null. */
export async function clockOutBlock(service: SupabaseClient, tenantId: string, shift: DutyShift): Promise<string | null> {
  if (await cashSessionOpen(service, tenantId, shift.cashSessionId)) return COUNT_DRAWER_FIRST;
  if (await tillSessionOpen(service, tenantId, shift)) return COUNT_TILL_FIRST;
  return null;
}

/** Whether a duty shift's till is still open: an F&B till (fb_cash_sessions) or a point-of-sale till (outlet_shifts). */
export async function tillSessionOpen(service: SupabaseClient, tenantId: string, shift: Pick<DutyShift, "department" | "tillSessionId">): Promise<boolean> {
  if (!shift.tillSessionId) return false;
  const from = shift.department === "outlet" ? "outlet_shifts" : "fb_cash_sessions";
  const { data } = await service.schema("hotel").from(from).select("status").eq("tenant_id", tenantId).eq("id", shift.tillSessionId).maybeSingle();
  return data?.status === "open";
}

async function cashSessionOpen(service: SupabaseClient, tenantId: string, sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  const { data } = await service.schema("hotel").from("cash_float_sessions").select("closed_at").eq("tenant_id", tenantId).eq("id", sessionId).maybeSingle();
  return Boolean(data && !data.closed_at);
}

/**
 * Starts a duty shift. A money department's shift starts by counting the float (openShift), so here it is refused,
 * except at the front desk with the hotel's shared desk drawer on: then a receptionist without a drawer of their own
 * is on duty and takes payments into the shared one.
 */
export async function startDutyShift(
  service: SupabaseClient,
  input: {
    tenantId: string;
    userId: string;
    userName: string;
    /** "outlet" (a point of sale) only comes from its till, with outletId: there is no menu entry for it. */
    department: ShiftDepartment | "outlet";
    outletId?: string | null;
    cashSessionId?: string | null;
    tillSessionId?: string | null;
    fromMoneyShift?: boolean;
    /** Clocked in on the clock screen: a money department's shift starts too, and its float is counted next. */
    fromClock?: boolean;
  },
): Promise<DutyResult> {
  const fromTill = Boolean(input.tillSessionId);
  const dept = input.department === "outlet" ? null : shiftDepartment(input.department);
  if (!dept && !(input.department === "outlet" && input.outletId)) return { ok: false, status: 400, error: "That department doesn't work in shifts." };
  const settings = await loadShiftSettings(service, input.tenantId);
  if (dept && !input.fromMoneyShift && !fromTill) {
    // (A point of sale has no mode of its own: selling there starts the seller's shift.)
    if (settings.departmentModes[dept.key] === "off") return { ok: false, status: 400, error: `${dept.label} doesn't use shifts at this hotel.` };
    if (dept.money && !input.fromClock && !(dept.key === "frontdesk" && settings.sharedDeskDrawer)) {
      return { ok: false, status: 409, code: "money_shift", error: "Open your shift with the float in the drawer on My shift." };
    }
  }
  const existing = await getOpenDutyShift(service, input.tenantId, input.userId);
  if (existing) {
    if (existing.department === input.department || input.fromClock) return { ok: true, shift: await withClockIn(service, existing) };
    return { ok: false, status: 409, code: "already_on", error: `You're already on shift in ${shiftLabel(existing.department)}. End that shift first.` };
  }
  const { data, error } = await table(service)
    .insert({ tenant_id: input.tenantId, user_id: input.userId, user_name: input.userName, department: input.department, outlet_id: input.outletId ?? null, cash_session_id: input.cashSessionId ?? null, till_session_id: input.tillSessionId ?? null })
    .select("*")
    .single();
  if (error || !data) {
    if (error?.code === "23505") {
      const again = await getOpenDutyShift(service, input.tenantId, input.userId);
      if (again) return { ok: true, shift: again };
    }
    return { ok: false, status: isMissingTable(error) ? 503 : 500, error: isMissingTable(error) ? MISSING : (error?.message ?? "Could not start the shift.") };
  }
  await recordAudit(service, { tenantId: input.tenantId, action: "staff_shift_started", entityType: "staff_shift", entityId: data.id as string, after: { department: input.department, money: Boolean(input.cashSessionId || input.tillSessionId) } });
  return { ok: true, shift: await withClockIn(service, mapDuty(data as Record<string, unknown>)) };
}

/**
 * Ends a duty shift with an optional handover note. Refused while its drawer is still open: cash is counted, never
 * walked away from. `by` is who ended it (a manager closing someone else's makes it "manager_closed").
 */
export async function endDutyShift(
  service: SupabaseClient,
  input: { tenantId: string; shift: DutyShift; by: { userId: string; name: string }; note?: string | null; kind?: "normal" | "auto_closed" | "manager_closed"; drawerClosed?: boolean },
): Promise<DutyResult> {
  if (input.shift.endedAt) return { ok: false, status: 409, error: "That shift has already ended." };
  if (!input.drawerClosed && (await cashSessionOpen(service, input.tenantId, input.shift.cashSessionId))) {
    return { ok: false, status: 409, code: "count_drawer", error: COUNT_DRAWER_FIRST };
  }
  if (!input.drawerClosed && (await tillSessionOpen(service, input.tenantId, input.shift))) {
    return { ok: false, status: 409, code: "count_till", error: COUNT_TILL_FIRST };
  }
  const kind = input.kind ?? (input.by.userId === input.shift.userId ? "normal" : "manager_closed");
  const note = input.note?.trim().slice(0, 1000) || null;
  const { data, error } = await table(service)
    .update({ ended_at: new Date().toISOString(), end_kind: kind, ended_by: input.by.userId, ended_by_name: input.by.name, handover_note: note ?? input.shift.handoverNote })
    .eq("tenant_id", input.tenantId)
    .eq("id", input.shift.id)
    .is("ended_at", null)
    .select("*")
    .maybeSingle();
  if (error) return { ok: false, status: 500, error: error.message };
  if (!data) return { ok: false, status: 409, error: "That shift has already ended." };
  if (input.shift.hrTimeEntryId) {
    await clockOutForShift(service, { tenantId: input.tenantId, entryId: input.shift.hrTimeEntryId, endedAt: data.ended_at as string, autoClosed: kind === "auto_closed" }).catch((e) => console.warn("[shifts] could not clock out", e));
  }
  await recordAudit(service, { tenantId: input.tenantId, action: "staff_shift_ended", entityType: "staff_shift", entityId: input.shift.id, after: { kind, department: input.shift.department, note: Boolean(note) } });
  return { ok: true, shift: mapDuty(data as Record<string, unknown>) };
}

/**
 * Called when a money shift opens: the person's duty row gets the drawer, or one is started for it. Best effort, so a
 * hotel that hasn't run the migration yet still opens drawers.
 */
export async function linkMoneyShiftOpened(service: SupabaseClient, p: { tenantId: string; userId: string; userName: string; cashSessionId: string; department: "frontdesk" | "cashier" | "events" }) {
  try {
    const open = await getOpenDutyShift(service, p.tenantId, p.userId);
    if (open) {
      if (!open.cashSessionId || !(await cashSessionOpen(service, p.tenantId, open.cashSessionId))) {
        await table(service).update({ cash_session_id: p.cashSessionId }).eq("id", open.id);
      }
      return;
    }
    await startDutyShift(service, { tenantId: p.tenantId, userId: p.userId, userName: p.userName, department: p.department, cashSessionId: p.cashSessionId, fromMoneyShift: true });
  } catch (e) {
    console.warn("[shifts] could not link the money shift to a duty shift", e);
  }
}

/** Called when a drawer is counted and closed: the duty shift holding it ends too, with the close notes as the handover. */
export async function linkMoneyShiftClosed(service: SupabaseClient, p: { tenantId: string; cashSessionId: string; by: { userId: string; name: string }; note?: string | null }) {
  try {
    const { data } = await table(service).select("*").eq("tenant_id", p.tenantId).eq("cash_session_id", p.cashSessionId).is("ended_at", null).maybeSingle();
    if (!data) return;
    await endDutyShift(service, { tenantId: p.tenantId, shift: mapDuty(data as Record<string, unknown>), by: p.by, note: p.note, drawerClosed: true });
  } catch (e) {
    console.warn("[shifts] could not end the duty shift with its drawer", e);
  }
}

/**
 * Duty shifts still open `autoCloseHours` after they started (or, for someone on the rota, 4 hours after their rota
 * slot ended) are closed as "Auto-closed" and the head of department is told. A shift still holding an open drawer is never closed here (the night audit flags the drawer instead).
 * `userId` limits it to one person (their own stale shift, closed when they next open the app).
 */
export async function autoCloseDutyShifts(service: SupabaseClient, tenantId: string, opts: { userId?: string; now?: Date } = {}): Promise<{ closed: DutyShift[]; heldByDrawer: DutyShift[] }> {
  const settings = await loadShiftSettings(service, tenantId);
  const now = (opts.now ?? new Date()).getTime();
  let timeZone: string | null = null;
  let q = table(service).select("*").eq("tenant_id", tenantId).is("ended_at", null);
  if (opts.userId) q = q.eq("user_id", opts.userId);
  const { data, error } = await q;
  if (error) return { closed: [], heldByDrawer: [] };
  const closed: DutyShift[] = [];
  const heldByDrawer: DutyShift[] = [];
  const openShifts = (data ?? []).map((r) => mapDuty(r as Record<string, unknown>));
  const slotEnds = await rotaEnds(service, tenantId, openShifts.flatMap((s) => (s.hrShiftId ? [s.hrShiftId] : [])));
  for (const shift of openShifts) {
    const slotEnd = shift.hrShiftId ? slotEnds.get(shift.hrShiftId) : undefined;
    const due = slotEnd ? new Date(slotEnd).getTime() + HOURS_AFTER_ROTA_END * 3_600_000 : new Date(shift.startedAt).getTime() + settings.autoCloseHours * 3_600_000;
    if (now < due) continue;
    if ((await cashSessionOpen(service, tenantId, shift.cashSessionId)) || (await tillSessionOpen(service, tenantId, shift))) {
      heldByDrawer.push(shift);
      continue;
    }
    const r = await endDutyShift(service, { tenantId, shift, by: { userId: shift.userId, name: "Night audit" }, kind: "auto_closed", drawerClosed: true });
    if (!r.ok) continue;
    closed.push(r.shift);
    const label = shiftLabel(shift.department);
    timeZone ??= await getHotelTimeZone(service, tenantId).catch(() => "UTC");
    const startedLabel = new Date(shift.startedAt).toLocaleString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    await sendAlert({
      tenantId,
      type: "staff_shift_auto_closed",
      title: `Shift auto-closed: ${shift.userName ?? "A staff member"}`,
      body: `${shift.userName ?? "Someone"}'s ${label} shift, started ${startedLabel}, was never ended, so it was closed ${slotEnd ? `${HOURS_AFTER_ROTA_END} hours after their rota shift ended` : `after ${settings.autoCloseHours} hours`}. Check their hours.`,
      severity: "warning",
      entityType: "staff_shift",
      entityId: shift.id,
      assigneeUserId: shift.userId,
      dedupeHours: 24,
    });
  }
  return { closed, heldByDrawer };
}

/** Handover notes left in this department in the last two days by others, that this person hasn't read yet. */
export async function unreadHandoverNotes(service: SupabaseClient, tenantId: string, userId: string, department: string): Promise<HandoverNote[]> {
  const since = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const { data, error } = await table(service)
    .select("id, user_name, department, ended_at, handover_note")
    .eq("tenant_id", tenantId)
    .eq("department", department)
    .neq("user_id", userId)
    .not("handover_note", "is", null)
    .gte("ended_at", since)
    .order("ended_at", { ascending: false })
    .limit(10);
  if (error || !data?.length) return [];
  const ids = data.map((r) => r.id as string);
  const { data: reads } = await service.schema("hotel").from("staff_shift_note_reads").select("shift_id").eq("user_id", userId).in("shift_id", ids);
  const read = new Set((reads ?? []).map((r) => r.shift_id as string));
  return data
    .filter((r) => !read.has(r.id as string))
    .map((r) => ({ shiftId: r.id as string, userName: (r.user_name as string | null) ?? null, department: r.department as string, endedAt: r.ended_at as string, note: r.handover_note as string }));
}

export async function markHandoverNotesRead(service: SupabaseClient, tenantId: string, userId: string, shiftIds: string[]) {
  if (!shiftIds.length) return;
  await service
    .schema("hotel")
    .from("staff_shift_note_reads")
    .upsert(shiftIds.map((id) => ({ shift_id: id, user_id: userId, tenant_id: tenantId })), { onConflict: "shift_id,user_id", ignoreDuplicates: true });
}

/** Everyone on shift now, newest first. */
export async function listOpenDutyShifts(service: SupabaseClient, tenantId: string): Promise<DutyShift[]> {
  const { data } = await table(service).select("*").eq("tenant_id", tenantId).is("ended_at", null).order("started_at", { ascending: false });
  const rows = (data ?? []).map((r) => mapDuty(r as Record<string, unknown>));
  // Older drawers were opened without a name saved; fall back to the person's account name.
  const unnamed = [...new Set(rows.filter((r) => !r.userName).map((r) => r.userId))];
  if (unnamed.length) {
    const names = new Map<string, string>();
    await Promise.all(unnamed.map(async (id) => {
      const { data: u } = await service.auth.admin.getUserById(id).catch(() => ({ data: null }));
      const meta = (u?.user?.user_metadata ?? {}) as Record<string, unknown>;
      const name = (meta.full_name ?? meta.name ?? meta.display_name) as string | undefined;
      if (name) names.set(id, name);
    }));
    for (const r of rows) if (!r.userName) r.userName = names.get(r.userId) ?? null;
  }
  return rows;
}
