import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { applyCountSheet, countSheetSchema, INV_MAX_ACTION_AGE_HOURS, invMetaSchema } from "@/lib/hms/inventory-offline";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";

/**
 * Saves a count sheet: tallies for a store, optionally finishing the count. Queueable (plan 6.4):
 * clientRef + duplicate answer, 24 h age limit, offline_at, audit offline_action_synced.
 * It only records what was counted. Posting the difference to the ledger stays online-only (counts/[id]/post).
 */
const Body = countSheetSchema.merge(invMetaSchema).extend({ slug: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!body.countId && !body.sheetRef && !body.clientRef) {
      return NextResponse.json({ error: "This count has no reference." }, { status: 400 });
    }

    const res = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "inventory-count-sheet",
      meta: body,
      maxAgeHours: INV_MAX_ACTION_AGE_HOURS,
      handler: (ctx) =>
        applyCountSheet({
          service: auth.service,
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          body,
          clockSkewMs: body.clockSkewMs,
          offlineAt: ctx.offlineAt,
          now: new Date(),
          clientRef: body.clientRef,
        }),
    });
    return NextResponse.json(res.body, { status: res.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    }
    console.error("[inventory stock-counts sheet POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
