import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { createLostFoundItem } from "@/lib/hms/housekeeping-lost-found";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema, hkPhotosSchema, storeHousekeepingPhotos } from "@/lib/hms/housekeeping-offline";

const PostSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  roomCode: z.string().max(20).optional(),
  reservationId: z.string().uuid().optional(),
  description: z.string().min(1).max(500),
  photoUrl: z.string().url().optional(),
  /** Small compressed pictures taken on the device (queued actions send these). */
  photos: hkPhotosSchema,
});

/** Queueable: a lost & found note (and photos) taken offline is logged once, with the time it was found. */
export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canLogLostFound) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "hk-lost-found",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        let roomUnitId: string | null = null;
        if (body.roomCode) {
          const { data: unit } = await auth.service
            .schema("hotel")
            .from("room_units")
            .select("id")
            .eq("tenant_id", auth.tenant.id)
            .eq("room_code", body.roomCode.trim())
            .maybeSingle();
          roomUnitId = unit?.id ?? null;
        }

        const stored = await storeHousekeepingPhotos(auth.service, auth.tenant.id, ctx.entityId, body.photos);
        if ("error" in stored) return { error: stored.error };

        const offlineIso = ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt.toISOString() : null;
        const created = await createLostFoundItem(auth.service, {
          tenantId: auth.tenant.id,
          roomUnitId,
          reservationId: body.reservationId ?? null,
          description: body.description,
          photoUrl: stored.urls[0] ?? body.photoUrl ?? null,
          foundByUserId: auth.user.id,
          id: ctx.entityId,
          foundAt: offlineIso,
          offlineAt: offlineIso,
        });
        if (created.duplicate) return { duplicate: true };
        return { ok: true, entityType: "lost_found_item", entityId: ctx.entityId };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping lost-found POST]", e);
    return NextResponse.json({ error: "Failed to log item." }, { status: 500 });
  }
}
