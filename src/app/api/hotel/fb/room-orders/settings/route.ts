import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { saveRoomExtensions } from "@/lib/hms/room-orders/setup";
import { getRoomOrderSettings, ROOM_ORDER_WAYS, updateRoomOrderSettings } from "@/lib/hms/room-orders/settings";
import { fbForbidden, requireFbApi } from "../../_lib";

/**
 * GET/POST /api/hotel/fb/room-orders/settings — the hotel's in-room ordering switches and each
 * room's phone extension (room service plan, RS-8). Changing them is for managers.
 */

const HHMM = z.string().regex(/^\d{2}:\d{2}$/, "Opening hours must be times like 07:00.");

const BodySchema = z.object({
  slug: z.string().min(1),
  settings: z
    .object({
      enabled: z.boolean(),
      outletId: z.string().uuid().nullable(),
      allowRoomCharge: z.boolean(),
      acceptWays: z.array(z.enum(ROOM_ORDER_WAYS)).max(3),
      askPin: z.boolean(),
      hoursOpen: HHMM.nullable(),
      hoursClose: HHMM.nullable(),
      maxOrderAmount: z.number().positive("The order limit must be more than zero.").max(1_000_000_000).nullable(),
      needsStaffAccept: z.boolean(),
      deliveryFee: z.number().nonnegative("The delivery fee can't be below zero.").max(1_000_000_000).nullable(),
    })
    .partial()
    .optional(),
  extensions: z
    .array(z.object({ roomUnitId: z.string().uuid(), extension: z.string().max(12).nullable() }))
    .max(2000)
    .optional(),
});

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!slug) return NextResponse.json({ error: "Missing hotel." }, { status: 400 });
  const auth = await requireFbApi(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ settings: await getRoomOrderSettings(auth.service, auth.tenant.id) });
}

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireFbApi(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const denied = fbForbidden(auth.capabilities, "canConfigure");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });

    let settings = null;
    if (body.settings) {
      const before = await getRoomOrderSettings(auth.service, auth.tenant.id);
      const patch = body.settings;
      if (patch.enabled && !(patch.outletId ?? before.outletId)) {
        return NextResponse.json({ error: "Choose the outlet that takes orders from rooms before switching it on." }, { status: 400 });
      }
      const result = await updateRoomOrderSettings(auth.service, auth.tenant.id, patch, auth.user.id);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
      settings = result.settings;
      await writeAuditLog({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "room_order_settings_changed",
        entityType: "room_order_settings",
        entityId: auth.tenant.id,
        before,
        after: result.settings,
      }).catch(() => undefined);
    }

    if (body.extensions?.length) {
      const saved = await saveRoomExtensions(auth.service, auth.tenant.id, body.extensions);
      if (!saved.ok) return NextResponse.json({ error: saved.error, settings }, { status: 400 });
    }

    return NextResponse.json({ ok: true, settings: settings ?? (await getRoomOrderSettings(auth.service, auth.tenant.id)) });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
