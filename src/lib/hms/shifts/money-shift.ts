import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveModes, type ShiftDepartment, type ShiftMode } from "@/lib/hms/shifts/departments";

/*
 * The money shift behind a payment. Every person who takes money works inside their own open shift
 * (a cash float session, the Cashier's engine). Nothing opens one on the spot any more: with no shift
 * open the payment is refused with a clear message and a link to open it.
 *
 * "Shared drawer at the desk": the hotel can choose one drawer for the whole front desk. Then a
 * payment from someone without their own shift goes into the desk's open drawer, and a shift change
 * is a handover (the outgoing person counts and closes, the next one takes over that float).
 */

export type ShiftSettings = {
  sharedDeskDrawer: boolean;
  /** Per department: required, optional or off (money departments are always required). */
  departmentModes: Record<ShiftDepartment, ShiftMode>;
  /** A duty shift still open this many hours after it started is closed by the night audit. */
  autoCloseHours: number;
};

export const NO_OPEN_SHIFT = "no_open_shift" as const;
export const NO_OPEN_SHIFT_MESSAGE = "You haven't opened your shift. Open it with your float, then record the payment.";

export function defaultShiftSettings(): ShiftSettings {
  return { sharedDeskDrawer: false, departmentModes: resolveModes(null), autoCloseHours: 16 };
}

export async function loadShiftSettings(service: SupabaseClient, tenantId: string): Promise<ShiftSettings> {
  const { data, error } = await service.schema("hotel").from("shift_settings").select("*").eq("tenant_id", tenantId).maybeSingle();
  if (error || !data) return defaultShiftSettings();
  const hours = Number(data.auto_close_hours);
  return {
    sharedDeskDrawer: Boolean(data.shared_desk_drawer),
    departmentModes: resolveModes((data.department_modes as Record<string, string> | null) ?? null),
    autoCloseHours: Number.isFinite(hours) && hours >= 4 && hours <= 48 ? hours : 16,
  };
}

export async function saveShiftSettings(service: SupabaseClient, tenantId: string, userId: string, patch: Partial<ShiftSettings>): Promise<{ ok: true } | { ok: false; error: string }> {
  const row: Record<string, unknown> = { tenant_id: tenantId, updated_by: userId, updated_at: new Date().toISOString() };
  if (patch.sharedDeskDrawer !== undefined) row.shared_desk_drawer = patch.sharedDeskDrawer;
  if (patch.departmentModes !== undefined) row.department_modes = resolveModes(patch.departmentModes);
  if (patch.autoCloseHours !== undefined) row.auto_close_hours = Math.min(48, Math.max(4, Math.round(patch.autoCloseHours)));
  const { error } = await service.schema("hotel").from("shift_settings").upsert(row, { onConflict: "tenant_id" });
  if (error) {
    const missing = /department_modes|auto_close_hours/.test(error.message) ? "20270121100000" : /shift_settings/.test(error.message) ? "20270120100000" : null;
    return { ok: false, error: missing ? `Run the staff shifts migration first (${missing}).` : error.message };
  }
  return { ok: true };
}

type SessionRow = Record<string, unknown> & { id: string };

/** The person's own open shift. */
export async function ownOpenSession(service: SupabaseClient, tenantId: string, userId: string): Promise<SessionRow | null> {
  const { data } = await service
    .schema("hotel")
    .from("cash_float_sessions")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("opened_by", userId)
    .is("closed_at", null)
    .order("opened_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as SessionRow | null) ?? null;
}

/** The desk's shared drawer, when one is open. */
export async function openDeskDrawer(service: SupabaseClient, tenantId: string): Promise<SessionRow | null> {
  const { data, error } = await service
    .schema("hotel")
    .from("cash_float_sessions")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("desk_drawer", true)
    .is("closed_at", null)
    .limit(1)
    .maybeSingle();
  if (error) return null;
  return (data as SessionRow | null) ?? null;
}

/**
 * The shift a payment belongs to: the person's own, or (shared drawer at the desk) the desk's open drawer.
 * `desk` says the payment is taken at the front desk; the Cashier and the outlets always need the person's own.
 */
export async function findMoneyShift(service: SupabaseClient, tenantId: string, userId: string, opts: { desk?: boolean } = {}): Promise<SessionRow | null> {
  const own = await ownOpenSession(service, tenantId, userId);
  if (own) return own;
  if (!opts.desk) return null;
  const settings = await loadShiftSettings(service, tenantId);
  if (!settings.sharedDeskDrawer) return null;
  return openDeskDrawer(service, tenantId);
}

export type MoneyShiftResult = { ok: true; session: SessionRow } | { ok: false; code: typeof NO_OPEN_SHIFT; error: string; status: 409 };

export async function requireMoneyShift(service: SupabaseClient, tenantId: string, userId: string, opts: { desk?: boolean } = {}): Promise<MoneyShiftResult> {
  const session = await findMoneyShift(service, tenantId, userId, opts);
  if (session) return { ok: true, session };
  return { ok: false, code: NO_OPEN_SHIFT, error: NO_OPEN_SHIFT_MESSAGE, status: 409 };
}
