import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { verifyManagerPin } from "@/lib/hms/folio";

/**
 * GET/POST /api/hotel/folio/cash-only — a "Cash only (no room charges)" stay (reservations.no_room_charges).
 * Its guest can't charge room-service orders to the room (room service plan, RS-8). Switching it on
 * is a safety step anyone at the desk may take; switching it off again needs a manager's PIN.
 */

const BodySchema = z.object({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  cashOnly: z.boolean(),
  managerPin: z.string().max(12).optional(),
});

const MISSING = "Run the room service migration (20261130110000) first.";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const reservationId = url.searchParams.get("reservationId") ?? "";
  if (!slug || !z.string().uuid().safeParse(reservationId).success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const auth = await requireHotelApiSection(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { data, error } = await auth.service.schema("hotel").from("reservations").select("no_room_charges").eq("tenant_id", auth.tenant.id).eq("id", reservationId).maybeSingle();
  if (error) return NextResponse.json({ error: MISSING, available: false }, { status: 200 });
  if (!data) return NextResponse.json({ error: "Stay not found." }, { status: 404 });
  return NextResponse.json({ cashOnly: data.no_room_charges === true, available: true });
}

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    if (!body.cashOnly && !(await verifyManagerPin(auth.service, auth.tenant.id, body.managerPin, auth.role))) {
      const error = body.managerPin?.trim() ? "That manager PIN isn't right." : "A manager's PIN is needed to allow room charges again.";
      return NextResponse.json({ error, needsPin: true }, { status: 403 });
    }

    const { data, error } = await auth.service
      .schema("hotel")
      .from("reservations")
      .update({ no_room_charges: body.cashOnly })
      .eq("tenant_id", auth.tenant.id)
      .eq("id", body.reservationId)
      .select("id")
      .maybeSingle();
    if (error) return NextResponse.json({ error: /no_room_charges/.test(error.message) ? MISSING : error.message }, { status: 400 });
    if (!data) return NextResponse.json({ error: "Stay not found." }, { status: 404 });

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: body.cashOnly ? "stay_set_cash_only" : "stay_room_charges_allowed",
      entityType: "reservation",
      entityId: body.reservationId,
      after: { no_room_charges: body.cashOnly },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, cashOnly: body.cashOnly });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
