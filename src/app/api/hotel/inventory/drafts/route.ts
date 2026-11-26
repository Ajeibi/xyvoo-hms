import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { draftSchema, INV_MAX_ACTION_AGE_HOURS, invMetaSchema, listOpenDrafts, saveDraft } from "@/lib/hms/inventory-offline";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";

const Body = invMetaSchema.extend({ slug: z.string().min(1), draft: draftSchema });

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "Missing hotel." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ drafts: await listOpenDrafts(auth.service, auth.tenant.id) });
}

/**
 * Saves a waste or receiving note as a draft. Queueable (clientRef, duplicate, 24 h limit, offline_at, audit).
 * Never moves stock: posting is a separate online step (drafts/[id]).
 */
export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const res = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: body.draft.kind === "waste" ? "inventory-waste-draft" : "inventory-receiving-draft",
      meta: body,
      maxAgeHours: INV_MAX_ACTION_AGE_HOURS,
      handler: (ctx) =>
        saveDraft({
          service: auth.service,
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          body: body.draft,
          entityId: ctx.entityId,
          clientRef: body.clientRef,
          offlineAt: ctx.offlineAt,
        }),
    });
    return NextResponse.json(res.body, { status: res.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    }
    console.error("[inventory drafts POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
