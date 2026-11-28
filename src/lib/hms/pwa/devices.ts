import type { SupabaseClient } from "@supabase/supabase-js";
import { isHmsAppId } from "@/lib/hms/pwa/apps";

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
};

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
  input: { tenantId: string; appId: string; deviceId: string | null; platform?: string; label?: string | null; userId?: string | null; userName?: string | null; seen: boolean },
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
    await service.schema("hotel").from("app_devices").upsert(row, { onConflict: "tenant_id,device_id" });
  } catch {
    /* recording a device must never break the page or the app */
  }
}

export async function listDevices(service: SupabaseClient, tenantId: string) {
  const full = await service
    .schema("hotel")
    .from("app_devices")
    .select("id, app_id, platform, device_label, installed_at, last_seen_at, last_user_name")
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
