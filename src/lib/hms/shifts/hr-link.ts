import type { SupabaseClient } from "@supabase/supabase-js";
import { loadDepartmentMerges } from "@/lib/hms/department-merges-store";
import { effectiveDepartments } from "@/lib/hms/department-merges";
import { departmentsForRoles, type ShiftDepartment } from "@/lib/hms/shifts/departments";

/*
 * Duty shifts and HR (staff shifts plan, decisions 13 to 17). A person whose login is linked to an HR record clocks
 * in by starting their shift and out by ending it: one hr_time_entries row, shared with the clock screen. The rota
 * only informs: a shift with no rota slot is allowed and marked "unplanned" for HR.
 *
 * Imported by duty.ts and by hr-time.ts, so it must not import either.
 */

/** A shift with a rota slot is closed for its owner this long after the slot ends. */
export const HOURS_AFTER_ROTA_END = 4;

const h = (service: SupabaseClient) => service.schema("hotel");

/** The active HR record of a login, or null. */
export async function employeeIdForUser(service: SupabaseClient, tenantId: string, userId: string): Promise<string | null> {
  const { data } = await h(service).from("hr_employees").select("id").eq("tenant_id", tenantId).eq("user_id", userId).eq("status", "active").limit(1);
  return (data?.[0]?.id as string | undefined) ?? null;
}

/** The published rota shift a clock-in belongs to: one starting up to 3 hours ahead or that started within its length. */
export async function matchRotaShift(service: SupabaseClient, tenantId: string, employeeId: string, at: Date): Promise<string | null> {
  const { data } = await h(service)
    .from("hr_shifts")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("employee_id", employeeId)
    .eq("status", "published")
    .lte("starts_at", new Date(at.getTime() + 3 * 3_600_000).toISOString())
    .gte("ends_at", at.toISOString())
    .order("starts_at")
    .limit(1);
  return (data?.[0]?.id as string | undefined) ?? null;
}

export type HrStamp = { hr_time_entry_id: string | null; hr_shift_id: string | null; unplanned: boolean };

/**
 * The clock-in behind a duty shift that has just started: the one already open (from the clock screen), or a new one
 * from the app. Null when the person has no HR record: they still work, and HR sees them under "Not in HR yet".
 */
export async function clockInForShift(service: SupabaseClient, p: { tenantId: string; userId: string; startedAt: string }): Promise<HrStamp | null> {
  const employeeId = await employeeIdForUser(service, p.tenantId, p.userId);
  if (!employeeId) return null;
  const openEntry = () => h(service).from("hr_time_entries").select("id, shift_id").eq("tenant_id", p.tenantId).eq("employee_id", employeeId).is("clock_out", null).maybeSingle();
  let { data: entry } = await openEntry();
  if (!entry) {
    const slot = await matchRotaShift(service, p.tenantId, employeeId, new Date(p.startedAt));
    const made = await h(service).from("hr_time_entries").insert({ tenant_id: p.tenantId, employee_id: employeeId, shift_id: slot, clock_in: p.startedAt, source: "app" }).select("id, shift_id").single();
    entry = made.data;
    if (made.error) {
      // Clocked in at the same moment on the clock screen: use that one.
      entry = made.error.code === "23505" ? (await openEntry()).data : null;
      if (!entry) console.warn("[shifts] could not clock in", made.error.message);
    }
    if (!entry) return { hr_time_entry_id: null, hr_shift_id: slot, unplanned: !slot };
  }
  const slotId = (entry.shift_id as string | null) ?? null;
  return { hr_time_entry_id: entry.id as string, hr_shift_id: slotId, unplanned: !slotId };
}

/**
 * Clocks out with the shift. A break still running is added first. A shift the system closed (nobody ended it) is
 * clocked out at the end of its rota slot when it has one, with a reason, so HR checks the hours before approving.
 */
export async function clockOutForShift(service: SupabaseClient, p: { tenantId: string; entryId: string; endedAt: string; autoClosed: boolean }): Promise<void> {
  const { data: e } = await h(service).from("hr_time_entries").select("id, clock_in, clock_out, break_minutes, break_started_at, shift_id").eq("tenant_id", p.tenantId).eq("id", p.entryId).maybeSingle();
  if (!e || e.clock_out) return;
  let out = new Date(p.endedAt).getTime();
  if (p.autoClosed && e.shift_id) {
    const { data: slot } = await h(service).from("hr_shifts").select("ends_at").eq("tenant_id", p.tenantId).eq("id", e.shift_id as string).maybeSingle();
    const slotEnd = slot ? new Date(slot.ends_at as string).getTime() : Number.NaN;
    if (Number.isFinite(slotEnd) && slotEnd < out) out = slotEnd;
  }
  // A clock-out must come after its clock-in.
  out = Math.max(out, new Date(e.clock_in as string).getTime() + 1000);
  const onBreak = e.break_started_at ? Math.max(0, Math.round((out - new Date(e.break_started_at as string).getTime()) / 60_000)) : 0;
  const { error } = await h(service)
    .from("hr_time_entries")
    .update({
      clock_out: new Date(out).toISOString(),
      break_started_at: null,
      break_minutes: (Number(e.break_minutes) || 0) + onBreak,
      ...(p.autoClosed ? { edited_reason: "Shift never ended, closed automatically. Check the hours." } : {}),
    })
    .eq("tenant_id", p.tenantId)
    .eq("id", p.entryId)
    .is("clock_out", null);
  if (error) console.warn("[shifts] could not clock out", error.message);
}

/** HR's own department names, matched to the shift departments. */
function departmentFromHrName(name: string | null | undefined): ShiftDepartment | null {
  const n = (name ?? "").toLowerCase();
  if (/front|recep/.test(n)) return "frontdesk";
  if (/cashier/.test(n)) return "cashier";
  if (/kitchen/.test(n)) return "kitchen";
  if (/restaurant|\bbar\b|food|beverage|f&b/.test(n)) return "fb";
  if (/store|inventory/.test(n)) return "store";
  if (/house ?keep/.test(n)) return "housekeeping";
  if (/mainten|engineer/.test(n)) return "maintenance";
  return null;
}

/** The department a clock-in on the clock screen starts a shift in: from their login's role, then their HR record. */
export async function departmentForClockIn(service: SupabaseClient, tenantId: string, userId: string, hrDepartment: string | null): Promise<ShiftDepartment | null> {
  const { data } = await h(service).from("memberships").select("department_role, status").eq("tenant_id", tenantId).eq("user_id", userId).limit(1);
  const member = data?.[0];
  if (!member || member.status === "suspended") return null;
  const role = member.department_role as string | null;
  const own = departmentsForRoles(role ? effectiveDepartments(role, await loadDepartmentMerges(tenantId, service)) : []);
  const fromHr = departmentFromHrName(hrDepartment);
  if (fromHr && (own.includes(fromHr) || own.length === 0)) return fromHr;
  return own[0] ?? null;
}

/** When each of these rota slots ends. */
export async function rotaEnds(service: SupabaseClient, tenantId: string, slotIds: string[]): Promise<Map<string, string>> {
  if (!slotIds.length) return new Map();
  const { data } = await h(service).from("hr_shifts").select("id, ends_at").eq("tenant_id", tenantId).in("id", slotIds);
  return new Map((data ?? []).map((r) => [r.id as string, r.ends_at as string]));
}

export type NotInHr = { userId: string; name: string; departments: string[]; shifts: number; lastStartedAt: string };

/** People who started shifts in the last 30 days whose login has no HR record (decision 16). */
export async function listNotInHr(service: SupabaseClient, tenantId: string): Promise<NotInHr[]> {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [{ data: shifts }, { data: linked }, { data: members }] = await Promise.all([
    h(service).from("staff_shifts").select("user_id, user_name, department, started_at").eq("tenant_id", tenantId).or(`started_at.gte.${since},ended_at.is.null`).order("started_at", { ascending: false }).limit(5000),
    h(service).from("hr_employees").select("user_id").eq("tenant_id", tenantId).not("user_id", "is", null),
    h(service).from("memberships").select("user_id").eq("tenant_id", tenantId),
  ]);
  const inHr = new Set((linked ?? []).map((r) => r.user_id as string));
  // Someone whose login has since been removed can't be linked.
  const stillHere = new Set((members ?? []).map((r) => r.user_id as string));
  const out = new Map<string, NotInHr>();
  for (const s of shifts ?? []) {
    const id = s.user_id as string;
    if (inHr.has(id) || !stillHere.has(id)) continue;
    const row = out.get(id) ?? { userId: id, name: "", departments: [], shifts: 0, lastStartedAt: s.started_at as string };
    row.name ||= (s.user_name as string | null) ?? "";
    row.shifts += 1;
    if (!row.departments.includes(s.department as string)) row.departments.push(s.department as string);
    out.set(id, row);
  }
  return [...out.values()].map((r) => ({ ...r, name: r.name || "Unnamed staff" }));
}
