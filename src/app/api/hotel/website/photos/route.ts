import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { deleteSitePhoto, isPhotoSlot, listSitePhotos, uploadSitePhoto } from "@/lib/hms/site/photos";
import { logSiteActivity } from "@/lib/hms/site/site";
import { requireWebsiteAdmin } from "@/lib/hms/site/state";

/** The photo spots the hotel can fill: the main photo, the gallery and one set per room type. */
async function state(tenant: { id: string; room_types: unknown }) {
  const rooms = normalizeRoomTypes(tenant.room_types);
  const photos = await listSitePhotos(tenant.id, rooms.map((r) => r.id));
  return { hero: photos.hero, gallery: photos.gallery, rooms: rooms.map((r) => ({ id: r.id, name: r.name, photos: photos.rooms[r.id] ?? [] })) };
}

/** GET /api/hotel/website/photos?slug= */
export async function GET(req: Request) {
  const result = await requireWebsiteAdmin(new URL(req.url).searchParams.get("slug") || "");
  if ("response" in result) return result.response;
  return NextResponse.json(await state(result.auth.tenant));
}

/** POST multipart: slug, slot ("hero" | "gallery" | "room-<id>"), file. */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const slug = String(form?.get("slug") || "");
  const slot = String(form?.get("slot") || "");
  const file = form?.get("file");
  const result = await requireWebsiteAdmin(slug);
  if ("response" in result) return result.response;
  if (!isPhotoSlot(slot) || !(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose a photo." }, { status: 400 });
  if (slot.startsWith("room-") && !normalizeRoomTypes(result.auth.tenant.room_types).some((r) => `room-${r.id}` === slot)) return NextResponse.json({ error: "Unknown room type." }, { status: 400 });

  const saved = await uploadSitePhoto(result.auth.tenant.id, slot, file);
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
  await logSiteActivity({ tenantId: result.auth.tenant.id, actor: result.actor, action: "photo_added", changes: { photo: { from: null, to: slot } } });
  return NextResponse.json(await state(result.auth.tenant));
}

const DeleteBody = z.object({ slug: z.string().min(1), path: z.string().min(1) });

/** DELETE { slug, path } */
export async function DELETE(req: Request) {
  const body = DeleteBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Choose a photo." }, { status: 400 });
  const result = await requireWebsiteAdmin(body.data.slug);
  if ("response" in result) return result.response;
  if (!(await deleteSitePhoto(result.auth.tenant.id, body.data.path))) return NextResponse.json({ error: "Could not remove that photo." }, { status: 400 });
  await logSiteActivity({ tenantId: result.auth.tenant.id, actor: result.actor, action: "photo_removed", changes: { photo: { from: body.data.path.split("/").slice(-2, -1)[0] ?? null, to: null } } });
  return NextResponse.json(await state(result.auth.tenant));
}
