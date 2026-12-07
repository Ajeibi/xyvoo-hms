import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { queueableMetaSchema } from "@/lib/hms/pwa/queueable";

/*
 * Server helpers for the housekeeping actions that can be queued on a device (plan section 7).
 * Queueable: start cleaning, mark cleaned (with supplies), raise a task (mark a room dirty), mark a guest
 * request done, log a guest request, report an issue, log lost & found (with photos).
 * Never queued: inspections that release a room to sellable, and supervisor assignments.
 */

/** Actions older than this are refused (hours). A shift is 8-12 hours, so a full day is the limit. */
export const HK_MAX_ACTION_AGE_HOURS = 24;

/** Photo limits. The device compresses first; the server refuses anything that still comes in too big. */
export const HK_MAX_PHOTOS = 3;
export const HK_MAX_PHOTO_BYTES = 450_000;
export const HK_PHOTO_BUCKET = "hotel-housekeeping-photos";

export const hkMetaSchema = queueableMetaSchema;

/** Photos sent as small data URLs (the device has already shrunk them). */
export const hkPhotosSchema = z.array(z.string().max(700_000).startsWith("data:image/")).max(HK_MAX_PHOTOS).optional();

const TASK_ORDER = ["dirty", "cleaning_in_progress", "cleaned", "inspected", "ready"] as const;

/**
 * Has someone else already moved this task past `toStatus`? Returns a plain sentence for the person to
 * read in the review list, or null when the action can go ahead.
 */
export async function taskConflictMessage(
  service: SupabaseClient,
  tenantId: string,
  taskId: string,
  toStatus: "cleaning_in_progress" | "cleaned",
): Promise<string | null> {
  return (await taskClash(service, tenantId, taskId, toStatus))?.message ?? null;
}

/**
 * The same check, saying which kind (offline plan section 6): "overtaken" when the room has already moved on
 * (the later status is simply not applied; info only), "gone" when the task is no longer there.
 */
export async function taskClash(
  service: SupabaseClient,
  tenantId: string,
  taskId: string,
  toStatus: "cleaning_in_progress" | "cleaned",
): Promise<{ kind: "overtaken" | "gone"; message: string } | null> {
  const message = await clashMessage(service, tenantId, taskId, toStatus);
  if (!message) return null;
  return { kind: message.startsWith("This task is no longer there") ? "gone" : "overtaken", message };
}

async function clashMessage(
  service: SupabaseClient,
  tenantId: string,
  taskId: string,
  toStatus: "cleaning_in_progress" | "cleaned",
): Promise<string | null> {
  const { data: task } = await service
    .schema("hotel")
    .from("housekeeping_tasks")
    .select("id,status,room_unit_id,inspected_by")
    .eq("tenant_id", tenantId)
    .eq("id", taskId)
    .maybeSingle();
  if (!task) return "This task is no longer there, so your update was not applied. Check the room.";
  const { data: unit } = await service.schema("hotel").from("room_units").select("room_code").eq("id", task.room_unit_id).maybeSingle();
  const room = (unit as { room_code?: string } | null)?.room_code ?? "this room";
  const at = TASK_ORDER.indexOf(task.status as (typeof TASK_ORDER)[number]);
  const to = TASK_ORDER.indexOf(toStatus);
  if (at < 0) return null;
  if (at >= TASK_ORDER.indexOf("inspected")) {
    return `Room ${room} was already cleaned and inspected by someone else, so your update was not applied.`;
  }
  if (at >= to) {
    return toStatus === "cleaned"
      ? `Room ${room} was already marked cleaned by someone else, so your update was not applied.`
      : `Room ${room} was already started by someone else, so your update was not applied.`;
  }
  return null;
}

type DecodedPhoto = { bytes: Buffer; type: string; ext: string };

export function decodePhoto(dataUrl: string): DecodedPhoto | null {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return null;
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length === 0 || bytes.length > HK_MAX_PHOTO_BYTES) return null;
  return { bytes, type: m[1], ext: m[1] === "image/png" ? "png" : m[1] === "image/webp" ? "webp" : "jpg" };
}

/** Stores the photos and returns their addresses. A path made from the action's id makes a resend overwrite, not duplicate. */
export async function storeHousekeepingPhotos(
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
    const { error } = await service.storage.from(HK_PHOTO_BUCKET).upload(path, decoded.bytes, { contentType: decoded.type, upsert: true });
    if (error) return { error: "Could not save the photo." };
    urls.push(service.storage.from(HK_PHOTO_BUCKET).getPublicUrl(path).data.publicUrl);
  }
  return { urls };
}
