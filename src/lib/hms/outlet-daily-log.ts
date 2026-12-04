import type { SupabaseClient } from "@supabase/supabase-js";
import type { DailyLogEntry } from "@/lib/hms/outlet-report-rules";

/*
 * The daily log of a point of sale (outlets plan, Phase 10; migration 20270108100000). Callers have already
 * checked the person holds the outlet and may change the entry (canEditLogEntry).
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status: number };
const COLUMNS = "id, business_date, notes, incidents, handover, author_id, author_name, created_at, updated_at";

const missing = (e: { code?: string; message?: string } | null) => Boolean(e && /42P01|PGRST205|outlet_daily_logs/.test(`${e.code} ${e.message}`));
const NOT_RUN = "The daily log isn't switched on yet. The database update (20270108100000_hms_outlet_daily_log) hasn't been run.";

const toEntry = (r: Record<string, unknown>): DailyLogEntry => ({
  id: String(r.id),
  businessDate: String(r.business_date),
  notes: (r.notes as string | null) ?? null,
  incidents: (r.incidents as string | null) ?? null,
  handover: (r.handover as string | null) ?? null,
  authorId: (r.author_id as string | null) ?? null,
  authorName: (r.author_name as string | null) ?? null,
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

/** Entries between two business dates, newest first; null when the table isn't there yet. */
export async function loadDailyLog(service: SupabaseClient, tenantId: string, outletId: string, from: string, to: string): Promise<DailyLogEntry[] | null> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_daily_logs")
    .select(COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .gte("business_date", from)
    .lte("business_date", to)
    .order("business_date", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error) return missing(error) ? null : [];
  return (data ?? []).map((r) => toEntry(r as Record<string, unknown>));
}

export async function loadLogEntry(service: SupabaseClient, tenantId: string, outletId: string, id: string): Promise<DailyLogEntry | null> {
  const { data } = await service.schema("hotel").from("outlet_daily_logs").select(COLUMNS).eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", id).maybeSingle();
  return data ? toEntry(data as Record<string, unknown>) : null;
}

type Text = { notes: string | null; incidents: string | null; handover: string | null };

export async function addLogEntry(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  actor: { userId: string; name: string },
  businessDate: string,
  text: Text,
): Promise<Result<DailyLogEntry>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_daily_logs")
    .insert({ tenant_id: tenantId, outlet_id: outletId, business_date: businessDate, ...text, author_id: actor.userId, author_name: actor.name })
    .select(COLUMNS)
    .single();
  if (error || !data) return { ok: false, status: missing(error) ? 409 : 400, error: missing(error) ? NOT_RUN : "The entry couldn't be saved." };
  return { ok: true, value: toEntry(data as Record<string, unknown>) };
}

export async function updateLogEntry(service: SupabaseClient, tenantId: string, outletId: string, id: string, text: Text): Promise<Result<DailyLogEntry>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_daily_logs")
    .update({ ...text, updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", id)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, status: 400, error: "The entry couldn't be saved." };
  if (!data) return { ok: false, status: 404, error: "That entry isn't there any more." };
  return { ok: true, value: toEntry(data as Record<string, unknown>) };
}

export async function deleteLogEntry(service: SupabaseClient, tenantId: string, outletId: string, id: string): Promise<Result<null>> {
  const { error } = await service.schema("hotel").from("outlet_daily_logs").delete().eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", id);
  if (error) return { ok: false, status: 400, error: "The entry couldn't be removed." };
  return { ok: true, value: null };
}
