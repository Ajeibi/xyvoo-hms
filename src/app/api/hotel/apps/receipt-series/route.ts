import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { reserveReceiptBlock } from "@/lib/hms/offline-money";
import { loadCashierSettings } from "@/lib/hms/cashier/settings";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";

const BodySchema = z.object({
  slug: z.string().min(1),
  deviceId: z.string().regex(/^[a-f0-9-]{36}$/, "Bad device id."),
});

/**
 * Hands this device a block of receipt numbers (offline plan OF-6), asked for while online. Offline, the
 * device prints receipts from the block (RC-D07-0045), so no two devices print the same number.
 */
export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const got = await reserveReceiptBlock(auth.service, auth.tenant.id, body.deviceId);
    if (!got.ok) return NextResponse.json({ error: got.error }, { status: 503 });
    const settings = await loadCashierSettings(auth.service, auth.tenant.id, normalizePricingSetup(auth.tenant.pricing_setup).currency);
    return NextResponse.json({ ok: true, deviceId: body.deviceId, deviceCode: got.block.deviceCode, prefix: settings.receiptPrefix || "RC", start: got.block.start, end: got.block.end });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
