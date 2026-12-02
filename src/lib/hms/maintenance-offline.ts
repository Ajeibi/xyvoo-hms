import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { decodePhoto } from "@/lib/hms/housekeeping-offline";
import { queueableMetaSchema } from "@/lib/hms/pwa/queueable";

/*
 * Server helpers for the maintenance actions that can be queued on a device (plan section 7).
 * Queueable: start (or resume) work, hold (with a reason, MX-6), complete (with notes and labour time), add a note,
 * add photos, log a new fault.
 * Never queued: assigning to others, changing priority, taking a room out of order, and parts (they take
 * stock out and book a cost). Those routes do not use the queueable contract.
 */

/** Actions older than this are refused (hours). A shift is 8-12 hours, so a full day is the limit. */
export const MT_MAX_ACTION_AGE_HOURS = 24;
export const MT_MAX_PHOTOS = 3;
export const MT_PHOTO_BUCKET = "hotel-maintenance-photos";

export const mtMetaSchema = queueableMetaSchema;

/** Photos sent as small data URLs (the device has already shrunk them). */
export const mtPhotosSchema = z.array(z.string().max(700_000).startsWith("data:image/")).max(MT_MAX_PHOTOS).optional();

type Row = { status: string; wo_number: string; technician_id: string | null } | null;

/**
 * Pure rule: has the server's order moved on so the queued action no longer makes sense?
 * Returns a plain sentence for the review list, or null when it can go ahead.
 * `who` is the person who last changed the status (when known).
 */
export function conflictFor(row: Row, action: "start" | "hold" | "complete" | "note", who: string | null): string | null {
  if (!row) return "This work order is no longer there, so your update was not applied. Check the job list.";
  const by = who ? ` by ${who}` : " by someone else";
  if (row.status === "completed") {
    return action === "note"
      ? null
      : `${row.wo_number} was already closed${by}, so your update was not applied. Look at the order and decide.`;
  }
  if (row.status === "cancelled") {
    return action === "note" ? null : `${row.wo_number} was cancelled${by}, so your update was not applied.`;
  }
  if (action === "hold" && row.status !== "in_progress") {
    return row.status === "on_hold" ? null : `${row.wo_number} is not being worked on, so it could not be put on hold.`;
  }
  if (action === "start" && row.status !== "in_progress" && !row.technician_id) {
    return `${row.wo_number} has nobody assigned. Assigning needs a connection and a manager, so it could not be started.`;
  }
  return null;
}

/**
 * Has this queued action already been applied? Its event row carries the clientRef. The shared dedupe looks at the
 * audit line, which is written only after the action finishes, so a resend that overlaps a slow first send would
 * otherwise see its own "completed" and call it a conflict.
 */
export async function workOrderActionApplied(service: SupabaseClient, tenantId: string, clientRef: string): Promise<boolean> {
  const { data } = await service
    .schema("hotel")
    .from("maintenance_work_order_events")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("client_ref", clientRef)
    .limit(1)
    .maybeSingle();
  return Boolean(data);
}

/** Looks the order up and applies conflictFor. Notes and photos are harmless on a closed order, so they go through. */
export async function workOrderConflictMessage(
  service: SupabaseClient,
  tenantId: string,
  id: string,
  action: "start" | "hold" | "complete" | "note",
): Promise<string | null> {
  const { data: row } = await service
    .schema("hotel")
    .from("maintenance_work_orders")
    .select("status, wo_number, technician_id")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  let who: string | null = null;
  if (row && (row.status === "completed" || row.status === "cancelled")) {
    const { data: ev } = await service
      .schema("hotel")
      .from("maintenance_work_order_events")
      .select("actor_name")
      .eq("work_order_id", id)
      .eq("kind", "status")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    who = (ev as { actor_name?: string | null } | null)?.actor_name ?? null;
  }
  return conflictFor(row as Row, action, who);
}

/** Stores the photos and returns their addresses. A new random name per send is fine: the event row (client_ref) is what dedupes. */
export async function storeMaintenancePhotos(
  service: SupabaseClient,
  tenantId: string,
  entityId: string,
  photos: string[] | undefined,
): Promise<{ urls: string[] } | { error: string }> {
  const urls: string[] = [];
  for (const [i, photo] of (photos ?? []).entries()) {
    const decoded = decodePhoto(photo);
    if (!decoded) return { error: `Photo ${i + 1} is too big or not a picture. Take it again.` };
    const path = `${tenantId}/${entityId}/${i + 1}-${randomUUID().slice(0, 8)}.${decoded.ext}`;
    const { error } = await service.storage.from(MT_PHOTO_BUCKET).upload(path, decoded.bytes, { contentType: decoded.type, upsert: true });
    if (error) return { error: "Could not save the photo." };
    urls.push(service.storage.from(MT_PHOTO_BUCKET).getPublicUrl(path).data.publicUrl);
  }
  return { urls };
}
