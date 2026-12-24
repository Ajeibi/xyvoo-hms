import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { INVENTORY_DENIED, INVENTORY_SECTIONS, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { recordWaste } from "@/lib/hms/inventory-stock";

/**
 * A person online decides what happens to a draft saved from a device. Online only, never queued:
 *   post:        waste drafts only. Takes the stock off through the normal waste routine (ledger, journal).
 *   mark_posted: a receiving draft that was opened in Receive stock and posted there; links the receipt.
 *   discard:     throws the draft away (kept on record, never deleted).
 */
const Body = z.discriminatedUnion("action", [
  z.object({ slug: z.string().min(1), action: z.literal("post") }),
  z.object({ slug: z.string().min(1), action: z.literal("mark_posted"), receiptId: z.string().uuid() }),
  z.object({ slug: z.string().min(1), action: z.literal("discard") }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, INVENTORY_SECTIONS, INVENTORY_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const db = auth.service.schema("hotel");
    const tenantId = auth.tenant.id;

    const { data: draft } = await db.from("inventory_offline_drafts").select("*").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
    if (!draft) return NextResponse.json({ error: "This draft is not there any more." }, { status: 404 });
    if (draft.status !== "draft") {
      return NextResponse.json({ error: `This draft was already ${draft.status === "posted" ? "posted" : "discarded"}.` }, { status: 409 });
    }
    const now = new Date().toISOString();
    const settle = (status: "posted" | "discarded", postedRef: string | null) =>
      db
        .from("inventory_offline_drafts")
        .update({ status, resolved_by: auth.user.id, resolved_at: now, posted_ref: postedRef })
        .eq("tenant_id", tenantId)
        .eq("id", id)
        .eq("status", "draft")
        .select("id")
        .maybeSingle();

    if (body.action === "discard") {
      const { data } = await settle("discarded", null);
      if (!data) return NextResponse.json({ error: "Someone else already dealt with this draft." }, { status: 409 });
      await recordAudit(auth.service, { tenantId, action: "inventory_draft_discarded", entityType: "inventory_offline_draft", entityId: id, after: { kind: draft.kind } });
      return NextResponse.json({ ok: true });
    }

    if (body.action === "mark_posted") {
      if (draft.kind !== "receiving") return NextResponse.json({ error: "Only a receiving note is posted as a receipt." }, { status: 400 });
      const { data } = await settle("posted", body.receiptId);
      if (!data) return NextResponse.json({ error: "Someone else already dealt with this draft." }, { status: 409 });
      await recordAudit(auth.service, { tenantId, action: "inventory_draft_posted", entityType: "inventory_offline_draft", entityId: id, after: { kind: "receiving", receiptId: body.receiptId } });
      return NextResponse.json({ ok: true });
    }

    // post (waste): claim the draft first so two people can't post it twice, put it back if the stock refuses.
    if (draft.kind !== "waste") return NextResponse.json({ error: "A receiving note is posted from Receive stock." }, { status: 400 });
    const p = (draft.payload ?? {}) as { itemId: string; qty: number; reason: string; note?: string };
    const claimed = await settle("posted", null);
    if (!claimed.data) return NextResponse.json({ error: "Someone else already dealt with this draft." }, { status: 409 });
    const result = await recordWaste(auth.service, {
      tenantId,
      itemId: p.itemId,
      locationId: draft.location_id as string,
      qty: p.qty,
      reason: p.reason,
      performedBy: auth.user.id,
      note: p.note ? `${p.note} (saved on a device)` : "Saved on a device, posted later",
    });
    if (result.error || !result.movement) {
      await db.from("inventory_offline_drafts").update({ status: "draft", resolved_by: null, resolved_at: null }).eq("tenant_id", tenantId).eq("id", id);
      return NextResponse.json({ error: result.error ?? "Could not record the waste." }, { status: 400 });
    }
    await db.from("inventory_offline_drafts").update({ posted_ref: result.movement.id as string }).eq("tenant_id", tenantId).eq("id", id);
    await recordAudit(auth.service, { tenantId, action: "inventory_draft_posted", entityType: "inventory_offline_draft", entityId: id, after: { kind: "waste", movementId: result.movement.id } });
    return NextResponse.json({ ok: true, qtyOnHand: result.qtyOnHand });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    console.error("[inventory drafts POST id]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
