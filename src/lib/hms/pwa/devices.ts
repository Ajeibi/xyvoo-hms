import type { SupabaseClient } from "@supabase/supabase-js";
import { isHmsAppId } from "@/lib/hms/pwa/apps";
import type { DeviceOfflineColumns, DevicePendingColumns } from "@/lib/hms/pwa/offline/warm-up";
import { STUCK_ONLINE_MS, STUCK_TOTAL_MS } from "@/lib/hms/pwa/offline/constants";
import { ATTENTION_ESCALATED_ALERT } from "@/lib/hms/attention-rules";
import { sendAlert } from "@/lib/hms/alerts";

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
  /** OF-11 (migration 20270118100000): a manager asked it to sign out, and since when it has held changes while online. */
  signout_requested_at?: string | null;
  pending_online_since?: string | null;
};

const BASE_COLUMNS = "id, app_id, platform, device_label, installed_at, last_seen_at, last_user_name";
const OFFLINE_COLUMNS = "offline_pages, offline_bytes, offline_oldest_at, storage_used, storage_quota, storage_kept, offline_reported_at";
const PENDING_COLUMNS = "pending_changes, pending_oldest_at";
const HARDENING_COLUMNS = "signout_requested_at, pending_online_since";

/**
 * Stuck (plan 8): holding changes not synced for over 2 hours while it was in contact with the server, or over
 * 24 hours in total. Such a device needs a person: it may be signed in to an old login, or its sync is failing.
 */
export function deviceStuck(row: Pick<DeviceRow, "pending_changes" | "pending_oldest_at" | "pending_online_since" | "last_seen_at">, now = Date.now()): boolean {
  if (!row.pending_changes || row.pending_changes <= 0) return false;
  const oldest = row.pending_oldest_at ? new Date(row.pending_oldest_at).getTime() : NaN;
  if (Number.isFinite(oldest) && now - oldest > STUCK_TOTAL_MS) return true;
  const since = row.pending_online_since ? new Date(row.pending_online_since).getTime() : NaN;
  const seen = new Date(row.last_seen_at).getTime();
  return Number.isFinite(since) && Number.isFinite(seen) && seen - since > STUCK_ONLINE_MS;
}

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
  // A removed device waiting to hear its sign-out is hidden (OF-11); its row goes once it has signed out.
  const hardened = await service
    .schema("hotel")
    .from("app_devices")
    .select(`${BASE_COLUMNS}, ${OFFLINE_COLUMNS}, ${PENDING_COLUMNS}, ${HARDENING_COLUMNS}`)
    .eq("tenant_id", tenantId)
    .is("removed_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (!hardened.error) return { rows: (hardened.data ?? []) as DeviceRow[], missing: false };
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

/**
 * Takes a device off the list and signs it out (OF-11): the row is hidden and flagged, the device hears it on its next
 * contact, moves any unsent changes to Needs attention, signs out, and the row is then deleted. A device without an id
 * (older page) can't be reached, so its row is just deleted. Before migration 20270118100000 it is deleted as before.
 */
export async function removeDevice(service: SupabaseClient, tenantId: string, id: string, by: string | null) {
  const at = new Date().toISOString();
  const flagged = await service
    .schema("hotel")
    .from("app_devices")
    .update({ removed_at: at, signout_requested_at: at, signout_requested_by: by })
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .not("device_id", "is", null)
    .select("id");
  if (!flagged.error && flagged.data?.length) return { ok: true, signsOut: true };
  const { error } = await service.schema("hotel").from("app_devices").delete().eq("tenant_id", tenantId).eq("id", id);
  return { ok: !error, signsOut: false };
}

/** A manager signs a device out from the Devices list (OF-11). False when the device can't be reached or the migration is missing. */
export async function requestDeviceSignOut(service: SupabaseClient, tenantId: string, id: string, by: string | null) {
  const { data, error } = await service
    .schema("hotel")
    .from("app_devices")
    .update({ signout_requested_at: new Date().toISOString(), signout_requested_by: by })
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .not("device_id", "is", null)
    .select("id");
  return !error && Boolean(data?.length);
}

/** Whether a manager asked this device to sign out, and whether it was also removed. Null when not (or before the migration). */
export async function pendingSignOut(service: SupabaseClient, tenantId: string, deviceId: string | null) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return null;
  const { data, error } = await service
    .schema("hotel")
    .from("app_devices")
    .select("id, signout_requested_at, removed_at")
    .eq("tenant_id", tenantId)
    .eq("device_id", deviceId)
    .maybeSingle();
  if (error || !data?.signout_requested_at) return null;
  return { id: data.id as string, removed: Boolean(data.removed_at) };
}

/** The device signed out after a request: a removed one leaves the list for good, any other is cleared. */
export async function finishSignOut(service: SupabaseClient, tenantId: string, rowId: string, removed: boolean) {
  const t = service.schema("hotel").from("app_devices");
  if (removed) await t.delete().eq("tenant_id", tenantId).eq("id", rowId);
  else
    await t
      .update({ signout_requested_at: null, signout_requested_by: null, pending_changes: 0, pending_oldest_at: null, pending_online_since: null, stuck_alerted_at: null })
      .eq("tenant_id", tenantId)
      .eq("id", rowId);
}

/**
 * After a device's report (OF-11): notes when it started holding changes while in contact, and alerts the managers once
 * when it is stuck. Cleared when it holds nothing. Best effort: never throws, and does nothing before the migration.
 */
export async function trackStuckDevice(service: SupabaseClient, tenantId: string, deviceId: string, now = Date.now()) {
  try {
    const t = () => service.schema("hotel").from("app_devices");
    const { data, error } = await t()
      .select("id, device_label, last_user_name, last_seen_at, pending_changes, pending_oldest_at, pending_online_since, stuck_alerted_at, removed_at")
      .eq("tenant_id", tenantId)
      .eq("device_id", deviceId)
      .maybeSingle();
    if (error || !data || data.removed_at) return;
    const row = data as unknown as DeviceRow & { stuck_alerted_at: string | null };
    if (!row.pending_changes || row.pending_changes <= 0) {
      if (row.pending_online_since || row.stuck_alerted_at) await t().update({ pending_online_since: null, stuck_alerted_at: null }).eq("id", row.id);
      return;
    }
    if (!row.pending_online_since) {
      const since = new Date(now).toISOString();
      await t().update({ pending_online_since: since }).eq("id", row.id).is("pending_online_since", null);
      row.pending_online_since = since;
    }
    if (row.stuck_alerted_at || !deviceStuck(row, now)) return;
    const { data: marked } = await t().update({ stuck_alerted_at: new Date(now).toISOString() }).eq("id", row.id).is("stuck_alerted_at", null).select("id");
    if (!marked?.length) return;
    const n = row.pending_changes;
    // Owners and general managers take this group of alerts.
    await sendAlert({
      tenantId,
      type: ATTENTION_ESCALATED_ALERT,
      title: "A device is holding changes it hasn't sent",
      body: `${row.device_label ?? "A device"}${row.last_user_name ? ` (${row.last_user_name})` : ""} has ${n} ${n === 1 ? "change" : "changes"} not synced. Open Apps, Devices: signing it out moves them to Needs attention.`,
      severity: "warning",
      entityType: "app_device",
      entityId: row.id,
      dedupeHours: 24,
    });
  } catch {
    /* never breaks the status check */
  }
}
