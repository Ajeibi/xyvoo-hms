import { randomUUID } from "node:crypto";
import { EVENT_PHOTO_BUCKET, bodyOf, eventRoute } from "@/lib/hms/events/api";
import { EventError } from "@/lib/hms/events/spaces";
import { decodePhoto } from "@/lib/hms/housekeeping-offline";

/** POST /api/hotel/events/photos - stores one picture (a hall, or proof of damage) and answers with its address. */
export async function POST(req: Request) {
  const body = await bodyOf(req);
  return eventRoute(body.slug, ["events", "events-settings"], async (ctx) => {
    const photo = typeof body.photo === "string" ? decodePhoto(body.photo) : null;
    if (!photo) throw new EventError("That photo is too big or not a picture. Try another.");
    const path = `${ctx.tenantId}/${randomUUID()}.${photo.ext}`;
    const bucket = ctx.db.storage.from(EVENT_PHOTO_BUCKET);
    const { error } = await bucket.upload(path, photo.bytes, { contentType: photo.type });
    if (error) throw new EventError("The photo couldn't be saved. Try again.", 500);
    return { url: bucket.getPublicUrl(path).data.publicUrl };
  });
}
