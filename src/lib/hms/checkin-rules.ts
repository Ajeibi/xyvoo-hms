import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneCountry } from "@/lib/hms/folio-invoice-link";
import { DEFAULT_ID_POLICY, ID_POLICIES, type IdPolicy } from "@/lib/hms/online-checkin-shared";
import { normalizeCheckInRules, rulesFromIdPolicy, type CheckInRules } from "@/lib/hms/checkin-rules-shared";

export * from "@/lib/hms/checkin-rules-shared";

/*
 * Server side of the hotel's check-in form rules (CP-1). One row per hotel in hotel.checkin_rules.
 * A hotel with no row yet (or before the migration has run) gets rules built from its old online
 * check-in ID policy, so nothing changes for it.
 */

async function oldIdPolicy(db: SupabaseClient, tenantId: string): Promise<IdPolicy> {
  const { data } = await db.schema("hotel").from("online_checkin_settings").select("id_policy").eq("tenant_id", tenantId).maybeSingle();
  const p = data?.id_policy as string | undefined;
  return (ID_POLICIES as readonly string[]).includes(p ?? "") ? (p as IdPolicy) : DEFAULT_ID_POLICY;
}

export type StoredCheckInRules = CheckInRules & { saved: boolean; updatedAt: string | null; tableReady: boolean };

export async function loadCheckInRules(db: SupabaseClient, tenantId: string): Promise<StoredCheckInRules> {
  const [{ data, error }, policy] = await Promise.all([
    db.schema("hotel").from("checkin_rules").select("fields,foreign_required,updated_at").eq("tenant_id", tenantId).maybeSingle(),
    oldIdPolicy(db, tenantId),
  ]);
  const fallback = rulesFromIdPolicy(policy);
  if (error || !data) return { ...fallback, saved: false, updatedAt: null, tableReady: !error };
  return { ...normalizeCheckInRules(data.fields, data.foreign_required, fallback), saved: true, updatedAt: (data.updated_at as string) ?? null, tableReady: true };
}

export async function saveCheckInRules(db: SupabaseClient, tenantId: string, rules: CheckInRules, userId: string | null) {
  const clean = normalizeCheckInRules(rules.fields, rules.foreignRequired);
  const { error } = await db
    .schema("hotel")
    .from("checkin_rules")
    .upsert(
      { tenant_id: tenantId, fields: clean.fields, foreign_required: clean.foreignRequired, updated_at: new Date().toISOString(), updated_by: userId },
      { onConflict: "tenant_id" },
    );
  return error ? { ok: false as const, error: error.message } : { ok: true as const, rules: clean };
}

/** The hotel's 2-letter country, used to tell guests from abroad apart. */
export async function hotelCountryCode(db: SupabaseClient, tenantId: string): Promise<string> {
  const { data } = await db.schema("hotel").from("profiles").select("country").eq("tenant_id", tenantId).not("country", "is", null).limit(1).maybeSingle();
  const country = typeof data?.country === "string" ? data.country.trim() || null : null;
  return phoneCountry(country);
}

/** Rules plus the hotel country: what every check-in path needs. */
export async function loadCheckInContext(db: SupabaseClient, tenantId: string) {
  const [rules, hotelCountry] = await Promise.all([loadCheckInRules(db, tenantId), hotelCountryCode(db, tenantId)]);
  return { rules, hotelCountry };
}
