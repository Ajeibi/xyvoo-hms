import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * A hotel's website photos. They live in the public tenant-assets bucket under
 * <tenant>/site/<slot>/<file>, so there is no table: a slot is a folder, and the files in it, oldest
 * first, are its photos. Slots: "hero", "gallery", and "room-<room type id>".
 */

const BUCKET = "tenant-assets";
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_PHOTOS_PER_SLOT = 12;
const SLOT = /^(?:hero|gallery|room-[a-z0-9-]{1,64})$/i;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export type SitePhoto = { path: string; url: string };
export type SitePhotos = { hero: SitePhoto[]; gallery: SitePhoto[]; rooms: Record<string, SitePhoto[]> };

export const isPhotoSlot = (slot: string) => SLOT.test(slot);

const prefix = (tenantId: string) => `${tenantId}/site`;

async function listSlot(tenantId: string, slot: string): Promise<SitePhoto[]> {
  const storage = createServerSupabaseClient().storage.from(BUCKET);
  const { data, error } = await storage.list(`${prefix(tenantId)}/${slot}`, { limit: 100, sortBy: { column: "name", order: "asc" } });
  if (error || !data) return [];
  return data
    .filter((f) => f.name && !f.name.startsWith(".") && f.id)
    .map((f) => {
      const path = `${prefix(tenantId)}/${slot}/${f.name}`;
      return { path, url: storage.getPublicUrl(path).data.publicUrl };
    });
}

/** Every photo the hotel has put on its website, for the room types given. */
export async function listSitePhotos(tenantId: string, roomTypeIds: string[]): Promise<SitePhotos> {
  const roomSlots = roomTypeIds.filter((id) => isPhotoSlot(`room-${id}`));
  const [hero, gallery, ...rooms] = await Promise.all([listSlot(tenantId, "hero"), listSlot(tenantId, "gallery"), ...roomSlots.map((id) => listSlot(tenantId, `room-${id}`))]);
  return { hero, gallery, rooms: Object.fromEntries(roomSlots.map((id, i) => [id, rooms[i]])) };
}

export async function uploadSitePhoto(tenantId: string, slot: string, file: { type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }): Promise<{ ok: true; photo: SitePhoto } | { ok: false; error: string }> {
  if (!isPhotoSlot(slot)) return { ok: false, error: "Unknown photo spot." };
  const ext = TYPES[file.type];
  if (!ext) return { ok: false, error: "Use a JPG, PNG or WebP photo." };
  if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: "Each photo must be 5MB or less." };
  const existing = await listSlot(tenantId, slot);
  const limit = slot === "hero" ? 1 : MAX_PHOTOS_PER_SLOT;
  if (existing.length >= limit) return { ok: false, error: slot === "hero" ? "There is already a main photo. Remove it first." : `At most ${MAX_PHOTOS_PER_SLOT} photos here.` };

  const service = createServerSupabaseClient();
  const { data: buckets } = await service.storage.listBuckets();
  if (!(buckets || []).some((b) => b.name === BUCKET)) await service.storage.createBucket(BUCKET, { public: true });

  const path = `${prefix(tenantId)}/${slot}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await service.storage.from(BUCKET).upload(path, await file.arrayBuffer(), { contentType: file.type, upsert: false, cacheControl: "31536000" });
  if (error) return { ok: false, error: error.message || "Could not upload the photo." };
  return { ok: true, photo: { path, url: service.storage.from(BUCKET).getPublicUrl(path).data.publicUrl } };
}

/** Only this hotel's own site photos can be removed. */
export async function deleteSitePhoto(tenantId: string, path: string): Promise<boolean> {
  if (!path.startsWith(`${prefix(tenantId)}/`) || path.includes("..")) return false;
  const { error } = await createServerSupabaseClient().storage.from(BUCKET).remove([path]);
  return !error;
}
