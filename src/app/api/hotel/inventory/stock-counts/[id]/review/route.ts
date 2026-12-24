import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { round3, stockAtCount } from "@/lib/hms/inventory-offline";

/**
 * A person online decides what to do with a count line that was flagged needs_review (stock moved between what
 * the counter saw and when they counted). Online only.
 *   use_records: the starting figure becomes what the records say the stock was when it was counted.
 *   keep_start:  the count keeps its own starting figure; the difference is accepted as it is.
 *   recount:     the tally is cleared so the line is counted again (the count goes back to Counting).
 */
const Body = z.object({
  slug: z.string().min(1),
  lineId: z.string().uuid(),
  decision: z.enum(["use_records", "keep_start", "recount"]),
});

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const tenantId = auth.tenant.id;
    const db = auth.service.schema("hotel");

    const { data: count } = await db.from("inventory_stock_counts").select("id,status,location_id").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
    if (!count) return NextResponse.json({ error: "Stock count not found." }, { status: 404 });
    if (count.status === "posted") return NextResponse.json({ error: "This count was already posted." }, { status: 409 });
    const { data: line } = await db.from("inventory_stock_count_lines").select("*").eq("count_id", id).eq("id", body.lineId).maybeSingle();
    if (!line) return NextResponse.json({ error: "Line not found." }, { status: 404 });
    if (line.review_status !== "needs_review") return NextResponse.json({ error: "This line is not waiting for review." }, { status: 409 });

    const now = new Date().toISOString();
    let patch: Record<string, unknown>;
    if (body.decision === "recount") {
      patch = { counted_qty: null, seen_qty: null, counted_at: null, review_status: null, review_note: null };
      await db.from("inventory_stock_counts").update({ status: "in_progress", updated_at: now }).eq("tenant_id", tenantId).eq("id", id).eq("status", "completed");
    } else if (body.decision === "keep_start") {
      patch = { review_status: "resolved", reviewed_by: auth.user.id, reviewed_at: now };
    } else {
      const countedAt = line.counted_at ? new Date(line.counted_at as string) : new Date();
      const [{ data: level }, { data: moved }] = await Promise.all([
        db.from("inventory_stock_levels").select("qty_on_hand").eq("tenant_id", tenantId).eq("location_id", count.location_id as string).eq("item_id", line.item_id as string).maybeSingle(),
        db.from("inventory_stock_movements").select("qty").eq("tenant_id", tenantId).eq("location_id", count.location_id as string).eq("item_id", line.item_id as string).gt("created_at", countedAt.toISOString()),
      ]);
      const after = round3((moved ?? []).reduce((s, r) => s + num((r as { qty: unknown }).qty), 0));
      patch = { system_qty: stockAtCount(level ? num(level.qty_on_hand) : 0, after), review_status: "resolved", reviewed_by: auth.user.id, reviewed_at: now };
    }
    const { error } = await db.from("inventory_stock_count_lines").update(patch).eq("id", body.lineId).eq("count_id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await recordAudit(auth.service, {
      tenantId,
      action: "inventory_count_line_reviewed",
      entityType: "inventory_stock_count",
      entityId: id,
      after: { lineId: body.lineId, decision: body.decision },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    console.error("[inventory count review]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
