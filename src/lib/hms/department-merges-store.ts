import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { effectiveDepartments, normalizeMerges, type DepartmentMerge } from "@/lib/hms/department-merges";

/*
 * Loads and saves a hotel's department merges. Tolerant of the table not existing yet (as capabilities.ts is
 * for hod_only_actions): with no table or no rows there are no merges and everything works as before.
 */

const missingTable = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /department_merges/i.test(error.message ?? "")));

async function readMerges(service: SupabaseClient, tenantId: string): Promise<DepartmentMerge[]> {
  const { data, error } = await service
    .schema("hotel")
    .from("department_merges")
    .select("host_role, absorbed_role")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true });
  if (error || !data) return [];
  return normalizeMerges(data.map((r) => ({ host: String(r.host_role), absorbed: String(r.absorbed_role) })));
}

/** One query per request and tenant (React cache), used wherever access is worked out from the layout or a page. */
const cachedMerges = cache((tenantId: string) => readMerges(createServerSupabaseClient(), tenantId));

/** The hotel's merges. Pass no client to share the per-request cache; pass one for work outside a render. */
export async function loadDepartmentMerges(tenantId: string, service?: SupabaseClient): Promise<DepartmentMerge[]> {
  try {
    return service ? await readMerges(service, tenantId) : await cachedMerges(tenantId);
  } catch {
    return [];
  }
}

/** A person's effective departments at a hotel, computed on the server from the hotel's setting. */
export async function loadEffectiveDepartments(tenantId: string, ownDepartment: string | null | undefined): Promise<string[]> {
  if (!ownDepartment?.trim()) return [];
  return effectiveDepartments(ownDepartment, await loadDepartmentMerges(tenantId));
}

/** Whether the merge table exists, so the admin screen can say the migration hasn't run. */
export async function departmentMergesAvailable(service: SupabaseClient): Promise<boolean> {
  const { error } = await service.schema("hotel").from("department_merges").select("id", { head: true, count: "exact" }).limit(1);
  return !missingTable(error);
}

export type SaveMergesResult = { ok: true; merges: DepartmentMerge[]; added: DepartmentMerge[]; removed: DepartmentMerge[] } | { ok: false; error: string };

const key = (m: DepartmentMerge) => `${m.host}\u0000${m.absorbed}`;

/**
 * Replaces the hotel's merges with `next` (cleaned first). Only the rows that changed are written, so what
 * was kept keeps its date. Nothing else is touched: removing a merge deletes no login, task or record.
 */
export async function saveDepartmentMerges(service: SupabaseClient, tenantId: string, userId: string, next: readonly DepartmentMerge[]): Promise<SaveMergesResult> {
  const wanted = normalizeMerges(next);
  const { data, error } = await service.schema("hotel").from("department_merges").select("host_role, absorbed_role").eq("tenant_id", tenantId);
  if (error) {
    return { ok: false, error: missingTable(error) ? "Department merging isn't switched on for this hotel yet. The database update hasn't been run." : error.message };
  }
  const current = normalizeMerges((data ?? []).map((r) => ({ host: String(r.host_role), absorbed: String(r.absorbed_role) })));
  const wantedKeys = new Set(wanted.map(key));
  const currentKeys = new Set(current.map(key));
  const removed = current.filter((m) => !wantedKeys.has(key(m)));
  const added = wanted.filter((m) => !currentKeys.has(key(m)));

  for (const m of removed) {
    const { error: delError } = await service
      .schema("hotel")
      .from("department_merges")
      .delete()
      .eq("tenant_id", tenantId)
      .eq("host_role", m.host)
      .eq("absorbed_role", m.absorbed);
    if (delError) return { ok: false, error: delError.message };
  }
  if (added.length) {
    const { error: insError } = await service
      .schema("hotel")
      .from("department_merges")
      .insert(added.map((m) => ({ tenant_id: tenantId, host_role: m.host, absorbed_role: m.absorbed, created_by: userId })));
    if (insError) return { ok: false, error: insError.message };
  }
  // The setup step is done once the page has been saved, even with no merges.
  await service
    .schema("hotel")
    .from("department_setup")
    .upsert({ tenant_id: tenantId, saved_by: userId, saved_at: new Date().toISOString() }, { onConflict: "tenant_id" });
  return { ok: true, merges: wanted, added, removed };
}

/** Whether an admin has saved the department setup page (a saved "no merges" counts). */
export async function isDepartmentSetupSaved(service: SupabaseClient, tenantId: string): Promise<boolean> {
  const { data, error } = await service.schema("hotel").from("department_setup").select("tenant_id").eq("tenant_id", tenantId).maybeSingle();
  return !error && Boolean(data);
}
