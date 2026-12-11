import type { SupabaseClient } from "@supabase/supabase-js";
import { isHmsAppId } from "@/lib/hms/pwa/apps";
import type { DeviceOfflineColumns, DevicePendingColumns } from "@/lib/hms/pwa/offline/warm-up";

export const DEVICE_ID_RE = /^[a-f0-9-]{36}$/;
const PLATFORMS = new Set(["android", "ios", "windows", "mac", "linux", "other"]);

export type DeviceRow = {
  id: string;
  app_id: string;
  platform: string | null;
  device_label: string | null;
  installed_at: string;
  last_seen_at: string;
  last_user_name: string | null;
  /** The saved copy for offline use, from the device's last report (null before it reports, or before the migration). */
  offline_pages?: number | null;
  offline_bytes?: number | null;
  offline_oldest_at?: string | null;
  storage_used?: number | null;
  storage_quota?: number | null;
  storage_kept?: boolean | null;
  offline_reported_at?: string | null;
  /** Changes on the device not synced yet, from its last report (OF-10; null before migration 20270116100000). */
  pending_changes?: number | null;
  pending_oldest_at?: string | null;
};

const BASE_COLUMNS = "id, app_id, platform, device_label, installed_at, last_seen_at, last_user_name";
const OFFLINE_COLUMNS = "offline_pages, offline_bytes, offline_oldest_at, storage_used, storage_quota, storage_kept, offline_reported_at";
const PENDING_COLUMNS = "pending_changes, pending_oldest_at";

/** A device is "active" if it checked in within 3 days; the app checks in whenever it opens or syncs. */
export function deviceActivity(lastSeenIso: string, now = Date.now()): "active" | "quiet" | "stale" {
  const age = now - new Date(lastSeenIso).getTime();
  if (age <= 3 * 86_400_000) return "active";
  return age <= 30 * 86_400_000 ? "quiet" : "stale";
}

/**
 * Records that a device has the app. One row per device and hotel (the device id is a random number kept
 * on the device). Only a short browser-and-system label is stored, never anything that identifies a person
 * beyond the name of the last login that opened the app. Best effort: never throws.
 */
export async function recordDevice(
  service: SupabaseClient,
  input: {
    tenantId: string;
    appId: string;
    deviceId: string | null;
    platform?: string;
    label?: string | null;
    userId?: string | null;
    userName?: string | null;
    seen: boolean;
    offline?: DeviceOfflineColumns | null;
    pending?: DevicePendingColumns | null;
  },
) {
  try {
    if (!isHmsAppId(input.appId)) return;
    const platform = PLATFORMS.has(input.platform ?? "") ? input.platform! : "other";
    const label = input.label?.replace(/[^\w .,()+-]/g, "").trim().slice(0, 60) || null;
    const now = new Date().toISOString();
    if (!input.deviceId || !DEVICE_ID_RE.test(input.deviceId)) {
      // No device id (older page): keep the old anonymous behaviour.
      await service.schema("hotel").from("app_devices").insert({ tenant_id: input.tenantId, app_id: input.appId, platform, device_label: label });
      return;
    }
    const row: Record<string, unknown> = { tenant_id: input.tenantId, device_id: input.deviceId, app_id: input.appId, platform, device_label: label, last_seen_at: now };
    if (input.userId) {
      row.last_user_id = input.userId;
      row.last_user_name = input.userName?.slice(0, 80) ?? null;
    }
    const table = () => service.schema("hotel").from("app_devices");
    // "Nothing waiting here" with no other report: clears an old count on a device we know, never adds a new device
    // (any browser tab says it once, so the Devices list would fill with every browser that opened the HMS).
    if (input.pending && !input.pending.pending_changes && !input.offline) {
      const { error } = await table()
        .update({ ...input.pending, last_seen_at: now, ...(input.userId ? { last_user_id: row.last_user_id, last_user_name: row.last_user_name } : {}) })
        .eq("tenant_id", input.tenantId)
        .eq("device_id", input.deviceId);
      if (!error) return;
    }
    // Richest row first; each column group needs its own migration (pending: 20270116100000, report: 20270109100000).
    const tries: Record<string, unknown>[] = [];
    if (input.offline && input.pending) tries.push({ ...row, ...input.offline, ...input.pending });
    if (input.pending) tries.push({ ...row, ...input.pending });
    if (input.offline) tries.push({ ...row, ...input.offline });
    for (const attempt of tries) {
      const { error } = await table().upsert(attempt, { onConflict: "tenant_id,device_id" });
      if (!error) return;
    }
    await table().upsert(row, { onConflict: "tenant_id,device_id" });
  } catch {
    /* recording a device must never break the page or the app */
  }
}

export async function listDevices(service: SupabaseClient, tenantId: string) {
  const withPending = await service
    .schema("hotel")
    .from("app_devices")
    .select(`${BASE_COLUMNS}, ${OFFLINE_COLUMNS}, ${PENDING_COLUMNS}`)
    .eq("tenant_id", tenantId)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (!withPending.error) return { rows: (withPending.data ?? []) as DeviceRow[], missing: false };
  const withReport = await service
    .schema("hotel")
    .from("app_devices")
    .select(`${BASE_COLUMNS}, ${OFFLINE_COLUMNS}`)
    .eq("tenant_id", tenantId)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (!withReport.error) return { rows: (withReport.data ?? []) as DeviceRow[], missing: false };
  const full = await service
    .schema("hotel")
    .from("app_devices")
    .select(BASE_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (!full.error) return { rows: (full.data ?? []) as DeviceRow[], missing: false };
  // Before the Phase 5 migration the extra columns do not exist; fall back to what Phase 1 stored.
  const basic = await service
    .schema("hotel")
    .from("app_devices")
    .select("id, app_id, platform, device_label, installed_at, last_seen_at")
    .eq("tenant_id", tenantId)
    .order("installed_at", { ascending: false })
    .limit(200);
  if (basic.error) return { rows: [] as DeviceRow[], missing: true };
  return { rows: (basic.data ?? []).map((r) => ({ ...r, last_user_name: null })) as DeviceRow[], missing: true };
}

export async function removeDevice(service: SupabaseClient, tenantId: string, id: string) {
  const { error } = await service.schema("hotel").from("app_devices").delete().eq("tenant_id", tenantId).eq("id", id);
  return !error;
}
