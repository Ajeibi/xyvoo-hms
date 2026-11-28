import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { ROOM_BOARD_SECTIONS } from "@/lib/hms/department-access";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { RC_MAX_ACTION_AGE_HOURS, rcMetaSchema } from "@/lib/hms/reception-offline";

const PostSchema = rcMetaSchema.extend({
  slug: z.string().min(1),
  body: z.string().min(1).max(2000),
});

const PatchSchema = z.object({
  slug: z.string().min(1),
  noteId: z.string().uuid(),
  body: z.string().min(1).max(2000),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ROOM_BOARD_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    // Queueable (Reception offline): clientRef, duplicate-safe (the note's id comes from the ref), refused when
    // older than 12 hours, offline_at stamped, and an `offline_action_synced` audit line.
    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "rc-room-note",
      meta: body,
      maxAgeHours: RC_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        if (body.clientRef) {
          const { data: unit } = await auth.service.schema("hotel").from("room_units").select("id").eq("tenant_id", auth.tenant.id).eq("id", id).maybeSingle();
          if (!unit) return { conflict: "This room is no longer there, so the note was not saved. Tell the front desk lead if it still matters." };
        }
        const offlineIso = ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt.toISOString() : null;
        const { data, error } = await auth.service
          .schema("hotel")
          .from("room_unit_notes")
          .insert({
            ...(body.clientRef ? { id: ctx.entityId } : {}),
            tenant_id: auth.tenant.id,
            room_unit_id: id,
            body: body.body,
            author_user_id: auth.user.id,
            ...(offlineIso ? { created_at: offlineIso, offline_at: offlineIso } : {}),
          })
          .select("id")
          .single();

        if (error && (error as { code?: string }).code === "23505") return { duplicate: true };
        if (error) return { error: error.message, status: 500 };

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "room_note_added",
          entityType: "room_unit",
          entityId: id,
          after: { noteId: data.id, offline: ctx.tookOffline },
        });
        return { ok: true, entityType: "room_note", entityId: data.id as string };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to save note." }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ROOM_BOARD_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { error } = await auth.service
      .schema("hotel")
      .from("room_unit_notes")
      .update({ body: body.body, updated_at: new Date().toISOString() })
      .eq("tenant_id", auth.tenant.id)
      .eq("room_unit_id", id)
      .eq("id", body.noteId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to update note." }, { status: 500 });
  }
}
