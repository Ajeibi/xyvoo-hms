import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneCountry } from "@/lib/hms/folio-invoice-link";
import { DEFAULT_ID_POLICY, ID_POLICIES, type IdPolicy } from "@/lib/hms/online-checkin-shared";
import { normalizeCheckInRules, rulesFromIdPolicy, type CheckInRules } from "@/lib/hms/checkin-rules-shared";
import { DEFAULT_CHECKIN_PAYMENT_RULES, normalizeCheckInPaymentRules, type CheckInPaymentRules } from "@/lib/hms/checkin-payment-shared";

export * from "@/lib/hms/checkin-rules-shared";
export * from "@/lib/hms/checkin-payment-shared";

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

export type StoredCheckInPaymentRules = CheckInPaymentRules & { columnsReady: boolean };

/**
 * Payment before check-in (CP-4). Read on its own, so the form rules keep working before the migration
 * that adds these columns (20270115100000) has run; until then nothing is due.
 */
export async function loadCheckInPaymentRules(db: SupabaseClient, tenantId: string): Promise<StoredCheckInPaymentRules> {
  const { data, error } = await db
    .schema("hotel")
    .from("checkin_rules")
    .select("due_kind,due_value,count_booking_deposits,company_billed_exempt,override_roles,override_reason_required")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) return { ...DEFAULT_CHECKIN_PAYMENT_RULES, columnsReady: false };
  if (!data) return { ...DEFAULT_CHECKIN_PAYMENT_RULES, columnsReady: true };
  return {
    ...normalizeCheckInPaymentRules({
      dueKind: data.due_kind,
      dueValue: data.due_value,
      countBookingDeposits: data.count_booking_deposits,
      companyBilledExempt: data.company_billed_exempt,
      overrideRoles: data.override_roles,
      overrideReasonRequired: data.override_reason_required,
    }),
    columnsReady: true,
  };
}

export async function saveCheckInPaymentRules(db: SupabaseClient, tenantId: string, rules: CheckInPaymentRules, userId: string | null) {
  const clean = normalizeCheckInPaymentRules(rules);
  const { error } = await db
    .schema("hotel")
    .from("checkin_rules")
    .update({
      due_kind: clean.dueKind,
      due_value: clean.dueValue,
      count_booking_deposits: clean.countBookingDeposits,
      company_billed_exempt: clean.companyBilledExempt,
      override_roles: clean.overrideRoles,
      override_reason_required: clean.overrideReasonRequired,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    })
    .eq("tenant_id", tenantId);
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
  const [rules, hotelCountry, payment] = await Promise.all([loadCheckInRules(db, tenantId), hotelCountryCode(db, tenantId), loadCheckInPaymentRules(db, tenantId)]);
  return { rules, hotelCountry, payment };
}
