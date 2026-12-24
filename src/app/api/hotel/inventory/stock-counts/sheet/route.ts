import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { applyCountSheet, countSheetSchema, INV_MAX_ACTION_AGE_HOURS, invMetaSchema } from "@/lib/hms/inventory-offline";
import { runOfflineAction } from "@/lib/hms/offline-contract";

/**
 * Saves a count sheet: tallies for a store, optionally finishing the count. Queueable (plan 6.4):
 * clientRef + duplicate answer, 24 h age limit, offline_at, audit offline_action_synced.
 * It only records what was counted. Posting the difference to the ledger stays online-only (counts/[id]/post).
 */
const Body = countSheetSchema.merge(invMetaSchema).extend({ slug: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!body.countId && !body.sheetRef && !body.clientRef) {
      return NextResponse.json({ error: "This count has no reference." }, { status: 400 });
    }

    // Clash rule (offline plan section 6): stock that moved since the sheet was opened never blocks the count.
    // The tallies are saved, the lines that differ are flagged, and the answer is "needs attention" for the store
    // manager. A count that was finished, posted or removed meanwhile is refused (nothing to save the tallies to).
    const res = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "inventory-count-sheet",
      endpoint: "/api/hotel/inventory/stock-counts/sheet",
      meta: body,
      maxAgeHours: INV_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const out = await applyCountSheet({
          service: auth.service,
          tenantId: auth.tenant.id,
          userId: auth.user.id,
          body,
          clockSkewMs: body.clockSkewMs,
          offlineAt: ctx.offlineAt,
          now: new Date(),
          clientRef: body.clientRef,
        });
        if ("conflict" in out) return { refused: out.conflict, code: "conflict", status: 409 };
        if ("error" in out) return { refused: out.error, status: 400 };
        if ("ok" in out) {
          const flagged = Number((out.result as { flagged?: number } | undefined)?.flagged ?? 0);
          if (flagged > 0) {
            return {
              ...out,
              needsAttention: `Saved. ${flagged} ${flagged === 1 ? "line differs" : "lines differ"} from the stock records (stock moved after it was seen), flagged for the store manager to check.`,
            };
          }
        }
        return out;
      },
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
