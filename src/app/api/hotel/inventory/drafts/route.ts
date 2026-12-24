import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { draftSchema, INV_MAX_ACTION_AGE_HOURS, invMetaSchema, listOpenDrafts, saveDraft } from "@/lib/hms/inventory-offline";
import { runOfflineAction } from "@/lib/hms/offline-contract";

const Body = invMetaSchema.extend({ slug: z.string().min(1), draft: draftSchema });

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "Missing hotel." }, { status: 400 });
  const auth = await requireHotelApiSection(slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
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
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const res = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: body.draft.kind === "waste" ? "inventory-waste-draft" : "inventory-receiving-draft",
      endpoint: "/api/hotel/inventory/drafts",
      meta: body,
      maxAgeHours: INV_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const out = await saveDraft({
          service: auth.service,
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          body: body.draft,
          entityId: ctx.entityId,
          clientRef: body.clientRef,
          offlineAt: ctx.offlineAt,
        });
        // A store or item removed meanwhile: refused with the reason, so it shows for review on the device.
        if ("conflict" in out) return { refused: out.conflict, code: "conflict", status: 409 };
        if ("error" in out) return { refused: out.error, status: 400 };
        return out;
      },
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
