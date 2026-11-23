import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { queueableMetaSchema, runQueueableAction } from "@/lib/hms/pwa/queueable";

/*
 * The demo queueable action: a low-priority shift note. Harmless on purpose, it exists to prove the
 * offline path (save, reload, reconnect, send once, review) before real departments use it in Phase 3.
 */

const Schema = queueableMetaSchema.extend({
  slug: z.string().min(1),
  body: z.string().trim().min(1, "Write something in the note.").max(500),
  /** Test switch: the server pretends someone else already changed this, so it goes to review. */
  demoConflict: z.boolean().optional(),
});

export async function POST(req: Request) {
  let body: z.infer<typeof Schema>;
  try {
    body = Schema.parse(await req.json());
  } catch (e) {
    return NextResponse.json({ error: e instanceof z.ZodError ? (e.issues[0]?.message ?? "Invalid request.") : "Invalid request." }, { status: 400 });
  }
  const auth = await requireHotelApiMember(body.slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const result = await runQueueableAction({
    service: auth.service,
    tenantId: auth.tenant.id,
    kind: "shift-note",
    meta: body,
    maxAgeHours: 24,
    handler: async (ctx) => {
      if (body.demoConflict) return { conflict: "Someone else already dealt with this, so your note was not saved. Look at it and decide." };
      const text = ctx.tookOffline && ctx.offlineAt ? `${body.body} (saved offline ${ctx.offlineAt.toISOString().slice(11, 16)} UTC)` : body.body;
      const { error } = await auth.service.schema("hotel").from("shift_notes").insert({
        id: ctx.entityId,
        tenant_id: auth.tenant.id,
        author_user_id: auth.user.id,
        body: `[Offline test] ${text}`,
        priority: "low",
      });
      // The row for this ref is already there (an earlier send got through): nothing more to write.
      if (error && (error as { code?: string }).code === "23505") return { duplicate: true };
      if (error) return { error: "Could not save the note.", status: 500 };
      return { ok: true, entityType: "shift_note", entityId: ctx.entityId };
    },
  });
  return NextResponse.json(result.body, { status: result.status });
}
