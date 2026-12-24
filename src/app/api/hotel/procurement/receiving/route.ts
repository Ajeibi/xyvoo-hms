import { NextResponse } from "next/server";
import { z } from "zod";
import { PROCUREMENT_DENIED, PROCUREMENT_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { listProcurementReceipts, receiveAgainstPurchaseOrder } from "@/lib/hms/procurement-receiving";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";

const QuerySchema = z.object({ slug: z.string().min(1), limit: z.coerce.number().int().positive().max(500).optional() });

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = QuerySchema.parse({ slug: url.searchParams.get("slug"), limit: url.searchParams.get("limit") ?? undefined });
    const auth = await requireHotelApiSection(query.slug, PROCUREMENT_SECTIONS, PROCUREMENT_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const receipts = await listProcurementReceipts(auth.service, auth.tenant.id, { limit: query.limit });
    return NextResponse.json({ receipts });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    console.error("[procurement/receiving GET]", e);
    return NextResponse.json({ error: "Failed to load receiving records." }, { status: 500 });
  }
}

const DISCREPANCY_VALUES = ["none", "short_delivered", "damaged", "wrong_item", "failed_inspection"] as const;

const LineSchema = z.object({
  purchaseOrderLineId: z.string().min(1),
  itemId: z.string().min(1),
  qtyReceived: z.coerce.number().min(0),
  qtyRejected: z.coerce.number().min(0).default(0),
  unitCost: z.coerce.number().min(0),
  discrepancyType: z.enum(DISCREPANCY_VALUES).default("none"),
  qualityPassed: z.boolean().default(true),
  qualityNotes: z.string().max(1000).optional(),
});

const PostSchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  poId: z.string().min(1),
  // Empty for a "deliver to outlet" order: those go to the point of sale, not a store.
  locationId: z.string().default(""),
  notes: z.string().max(2000).optional(),
  lines: z.array(LineSchema).min(1),
});

/** receiveAgainstPurchaseOrder's words when the order is no longer open for receiving. */
const NOT_OPEN = /must be marked as ordered/i;

export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, PROCUREMENT_SECTIONS, PROCUREMENT_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    // Plan section 6 (OF-9): goods received offline against an order received or closed since go to Needs attention.
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "procurement-receive",
      endpoint: "/api/hotel/procurement/receiving",
      meta: body,
      handler: async (ctx) => {
        const { receipt, error, billNote } = await receiveAgainstPurchaseOrder(auth.service, {
          tenantId: auth.tenant.id,
          poId: body.poId,
          locationId: body.locationId,
          receivedBy: auth.user.id,
          receivedByName: auth.actor.name,
          baseCurrency: normalizePricingSetup(auth.tenant.pricing_setup).currency,
          notes: body.notes,
          lines: body.lines,
        });
        if (error || !receipt) {
          if (error && NOT_OPEN.test(error) && ctx.tookOffline) {
            return {
              refused: "This purchase order was already received in full (or closed) after these goods were counted offline, so they weren't booked in a second time. Check the delivery against the order.",
              code: "conflict",
              status: 409,
              record: { type: "purchase_order", ref: body.poId },
            };
          }
          return { refused: error ?? "Could not record receiving note.", status: 400 };
        }
        return { ok: true, entityType: "procurement_receipt", entityId: String(receipt.id), result: { receipt, billNote: billNote ?? null } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
