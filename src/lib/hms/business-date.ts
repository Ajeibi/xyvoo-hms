import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_FB_TIME_ZONE, isValidTimeZone } from "@/lib/hms/fb-price-rules";

/*
 * The hotel's business date: the day the hotel is still trading on, which can lag the calendar
 * until the night audit closes it. It is the day after the last night audit that stands (or the
 * start date an owner set, or today when nothing has been audited). Nothing is stored for it, so
 * it can't drift from the audits. Other modules that need "which day is this posting for" should
 * call getBusinessDate here instead of reading the clock.
 */

export function addDaysToDate(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetweenDates(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000);
}

/** The calendar date at the hotel, as YYYY-MM-DD. */
export function hotelLocalDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** A moment shown at the hotel's clock, as "YYYY-MM-DD HH:mm". */
export function hotelDateTime(at: string | Date, timeZone: string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return String(at);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${hotelLocalDate(d, timeZone)} ${time}`;
}

export function hotelLocalHour(now: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
}

function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - at.getTime();
}

/**
 * A moment written the way stays keep their arrival and departure: the hotel's clock time with a "Z"
 * on it (a stay booked to arrive at 14:00 is kept as 14:00Z and shown in UTC). Use it when a real
 * moment, such as "now" at check-out, goes into one of those fields, or it would read an hour off.
 */
export function hotelWallClockIso(at: Date, timeZone: string): string {
  return new Date(at.getTime() + offsetMs(at, timeZone)).toISOString();
}

/** The UTC instants where a hotel-local calendar day starts and ends. */
export function zonedDayBounds(date: string, timeZone: string): { start: string; end: string } {
  const startOf = (d: string) => {
    const guess = new Date(`${d}T00:00:00Z`);
    return new Date(guess.getTime() - offsetMs(guess, timeZone));
  };
  return { start: startOf(date).toISOString(), end: startOf(addDaysToDate(date, 1)).toISOString() };
}

export type BusinessDateInput = {
  /** The latest audited date whose posting still stands. */
  lastAudited: string | null;
  /** Start date an owner set. */
  startDate: string | null;
  /** The hotel's calendar date today. */
  today: string;
};

export function pickBusinessDate({ lastAudited, startDate, today }: BusinessDateInput): string {
  const afterAudit = lastAudited ? addDaysToDate(lastAudited, 1) : null;
  if (afterAudit && startDate) return startDate > afterAudit ? startDate : afterAudit;
  return afterAudit ?? startDate ?? today;
}

/**
 * The next day to close. That is the business date, except before a hotel's first close: with no
 * closed day and no start date the business date is always today, which never finishes, so the
 * first day to close is yesterday.
 */
export function nextDayToClose(p: { businessDate: string; lastAudited: string | null; startDate: string | null; today: string }): string {
  return !p.lastAudited && !p.startDate ? addDaysToDate(p.today, -1) : p.businessDate;
}

/** A day can be closed once it has finished at the hotel. */
export function isAuditable(date: string, today: string): boolean {
  return date < today;
}

export async function getHotelTimeZone(service: SupabaseClient, tenantId: string): Promise<string> {
  const { data } = await service.schema("hotel").from("tenant_fb_settings").select("time_zone").eq("tenant_id", tenantId).maybeSingle();
  return typeof data?.time_zone === "string" && isValidTimeZone(data.time_zone) ? data.time_zone : DEFAULT_FB_TIME_ZONE;
}

/** The latest audited date that still stands (not reversed). An empty day rolled forward counts. */
export async function getLastAuditedDate(service: SupabaseClient, tenantId: string): Promise<string | null> {
  const { data: runs } = await service
    .schema("hotel")
    .from("night_audit_runs")
    .select("audit_date,journal_entry_id")
    .eq("tenant_id", tenantId)
    .order("audit_date", { ascending: false })
    .limit(30);
  if (!runs?.length) return null;
  const ids = runs.map((r) => r.journal_entry_id as string | null).filter((id): id is string => Boolean(id));
  const reversed = new Set<string>();
  if (ids.length > 0) {
    const { data: entries } = await service.schema("hotel").from("journal_entries").select("id,reversed_by").eq("tenant_id", tenantId).in("id", ids);
    for (const e of entries ?? []) if (e.reversed_by) reversed.add(e.id as string);
  }
  const standing = runs.find((r) => !r.journal_entry_id || !reversed.has(r.journal_entry_id as string));
  return (standing?.audit_date as string | undefined) ?? null;
}

/** True when the day has a night audit that still stands (not reversed). */
export async function isDayClosed(service: SupabaseClient, tenantId: string, date: string): Promise<boolean> {
  const { data: run } = await service.schema("hotel").from("night_audit_runs").select("journal_entry_id").eq("tenant_id", tenantId).eq("audit_date", date).maybeSingle();
  if (!run) return false;
  if (!run.journal_entry_id) return true;
  const { data: entry } = await service.schema("hotel").from("journal_entries").select("reversed_by").eq("tenant_id", tenantId).eq("id", run.journal_entry_id as string).maybeSingle();
  return !entry?.reversed_by;
}

export type BusinessDateInfo = {
  businessDate: string;
  today: string;
  timeZone: string;
  lastAudited: string | null;
  /** Whole days the business date trails the calendar. */
  daysBehind: number;
  /** The next day to close: the business date, or yesterday when nothing has been closed yet. */
  closeDate: string;
  /** True once `closeDate` has finished at the hotel, so it can be closed. */
  canAudit: boolean;
};

/** Why `auditDate` can't be closed now, or null when it can. `closed`: that day has a close that still stands. Pure. */
export function closeDayProblem(info: BusinessDateInfo, auditDate: string, closed: boolean): string | null {
  const { businessDate, closeDate, lastAudited, today } = info;
  if (auditDate === closeDate && info.canAudit) return null;
  if (auditDate === closeDate || (auditDate === today && auditDate === businessDate)) {
    return `${auditDate} hasn't finished yet at the hotel. It can be closed from tomorrow.`;
  }
  if (auditDate > closeDate) return `Days are closed in order. Close ${closeDate} first.`;
  if (closed) {
    return `${auditDate} is already closed. The business date is ${businessDate}. To redo a closed day, reverse its journal entry (or, if nothing was posted for it, reopen it from the history).`;
  }
  if (!lastAudited || auditDate > lastAudited) {
    return `${auditDate} isn't closed, but closing starts from ${closeDate}. To start earlier, an owner or admin can change "Start from" in the night audit settings.`;
  }
  return `${auditDate} isn't closed, but a later day is, and days are closed in order. The next day to close is ${closeDate}.`;
}

/** The date a posting made now belongs to: the hotel's business date, or its own today if that can't be read. */
export async function postingDate(service: SupabaseClient, tenantId: string): Promise<string> {
  try {
    return (await getBusinessDate(service, tenantId)).businessDate;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export async function getBusinessDate(service: SupabaseClient, tenantId: string, now: Date = new Date()): Promise<BusinessDateInfo> {
  const [timeZone, lastAudited, settings] = await Promise.all([
    getHotelTimeZone(service, tenantId),
    getLastAuditedDate(service, tenantId),
    service.schema("hotel").from("night_audit_settings").select("start_date").eq("tenant_id", tenantId).maybeSingle(),
  ]);
  const today = hotelLocalDate(now, timeZone);
  const startDate = (settings.data?.start_date as string | null) ?? null;
  const businessDate = pickBusinessDate({ lastAudited, startDate, today });
  const closeDate = nextDayToClose({ businessDate, lastAudited, startDate, today });
  return {
    businessDate,
    today,
    timeZone,
    lastAudited,
    daysBehind: Math.max(0, daysBetweenDates(businessDate, today)),
    closeDate,
    canAudit: isAuditable(closeDate, today),
  };
}
