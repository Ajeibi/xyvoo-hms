import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { queueableMetaSchema, type QueueableOutcome } from "@/lib/hms/pwa/queueable";

/*
 * Server helpers for the store actions that can wait on a device (plan section 7, Inventory).
 *   Queueable: count tallies (a count sheet), and waste / receiving notes saved as DRAFTS.
 *   Never queued: posting stock movements to the ledger, transfers between stores, requisition issues.
 * A draft never touches the stock ledger. A person online reads it and posts it (waste), opens it in the
 * Receive stock form (receiving) or discards it.
 * Counts are conflict-prone: the device sends the tally AND the stock level it saw. If stock moved in between,
 * the line is flagged needs_review and the count can't be posted until someone decides. Nothing is overwritten.
 */

/** Actions older than this are refused (hours). */
export const INV_MAX_ACTION_AGE_HOURS = 24;
/** Differences smaller than this are rounding, not movement. */
export const QTY_TOLERANCE = 0.0005;

export const invMetaSchema = queueableMetaSchema;

export const countSheetSchema = z.object({
  /** An existing count on the server (opened online earlier). */
  countId: z.string().uuid().optional(),
  /** A count started on a device: its own stable reference, shared by every save of that sheet. */
  sheetRef: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
  locationId: z.string().uuid(),
  notes: z.string().max(1000).optional(),
  complete: z.boolean().default(false),
  lines: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        countedQty: z.number().min(0).max(1_000_000_000),
        /** Stock level on the person's screen when they counted. */
        seenQty: z.number().min(-1_000_000_000).max(1_000_000_000),
        /** When this line was counted (device time, ISO). */
        countedAt: z.string().max(40),
      }),
    )
    .max(1000),
});
export type CountSheetBody = z.infer<typeof countSheetSchema>;

const draftLineSchema = z.object({
  itemId: z.string().uuid(),
  itemName: z.string().max(200).optional(),
  qtyReceived: z.number().positive().max(1_000_000_000),
});

export const draftSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("waste"),
    locationId: z.string().uuid(),
    itemId: z.string().uuid(),
    itemName: z.string().max(200).optional(),
    qty: z.number().positive().max(1_000_000_000),
    reason: z.string().min(1).max(500),
    note: z.string().max(1000).optional(),
  }),
  z.object({
    kind: z.literal("receiving"),
    locationId: z.string().uuid(),
    supplierId: z.string().uuid().optional(),
    supplierName: z.string().max(200).optional(),
    procurementReference: z.string().max(200).optional(),
    notes: z.string().max(2000).optional(),
    lines: z.array(draftLineSchema).min(1).max(200),
  }),
]);
export type DraftBody = z.infer<typeof draftSchema>;

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Plain quantity for messages: 12, 12.5. */
const q = (n: number) => String(round3(n));

/**
 * The stock the server believes was on hand when the line was counted: today's level, minus whatever moved
 * after the count time. Pure, so the rule is tested in Node.
 */
export function stockAtCount(liveQty: number, movedAfterCount: number): number {
  return round3(liveQty - movedAfterCount);
}

export type LineJudgement = { needsReview: boolean; note: string | null };

/**
 * Pure rule for one tallied line. `seenQty` is what the person saw, `atCountQty` is the server's view of the stock
 * at the moment they counted, `basisQty` is the count's own starting figure when the line already existed
 * (so a count opened days ago online is checked too). A difference means stock moved, so the tally is kept but
 * the line goes to review: the variance would be measured against the wrong starting figure.
 */
export function judgeCountLine(input: { seenQty: number; atCountQty: number; basisQty?: number | null }): LineJudgement {
  const { seenQty, atCountQty, basisQty } = input;
  if (Math.abs(atCountQty - seenQty) > QTY_TOLERANCE) {
    const diff = round3(atCountQty - seenQty);
    return {
      needsReview: true,
      note: `You saw ${q(seenQty)} on screen, but the records show ${q(atCountQty)} when you counted (${diff > 0 ? "+" : ""}${q(diff)}). Stock moved in between, so check this line before posting.`,
    };
  }
  if (basisQty != null && Math.abs(atCountQty - basisQty) > QTY_TOLERANCE) {
    const diff = round3(atCountQty - basisQty);
    return {
      needsReview: true,
      note: `This count started at ${q(basisQty)}, but the records show ${q(atCountQty)} when you counted (${diff > 0 ? "+" : ""}${q(diff)}). Stock moved since the count was opened, so check this line before posting.`,
    };
  }
  return { needsReview: false, note: null };
}

/** The device time of a line in server time (skew-corrected), never in the future. */
export function lineCountedAt(countedAt: string, clockSkewMs: number | undefined, now: Date): Date {
  const t = new Date(countedAt).getTime();
  if (Number.isNaN(t)) return now;
  const corrected = t + (clockSkewMs ?? 0);
  return new Date(Math.min(corrected, now.getTime()));
}

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};

/** Net stock movement per item at a location after a given time (per item, since each line has its own time). */
async function movedAfter(
  service: SupabaseClient,
  tenantId: string,
  locationId: string,
  itemId: string,
  after: Date,
): Promise<number> {
  const { data } = await service
    .schema("hotel")
    .from("inventory_stock_movements")
    .select("qty")
    .eq("tenant_id", tenantId)
    .eq("location_id", locationId)
    .eq("item_id", itemId)
    .gt("created_at", after.toISOString());
  return round3((data ?? []).reduce((s, r) => s + num((r as { qty: unknown }).qty), 0));
}

export type CountSheetResult = { countId: string; lines: number; flagged: number; skipped: number; completed: boolean };

/** Applies one saved count sheet. Returns a queueable outcome (conflict when the count has moved on). */
export async function applyCountSheet(args: {
  service: SupabaseClient;
  tenantId: string;
  userId: string;
  body: CountSheetBody;
  clockSkewMs?: number;
  offlineAt: Date | null;
  now: Date;
  clientRef?: string;
}): Promise<QueueableOutcome> {
  const { service, tenantId, body, now } = args;
  const db = () => service.schema("hotel");

  const { data: location } = await db().from("inventory_locations").select("id,name").eq("tenant_id", tenantId).eq("id", body.locationId).maybeSingle();
  if (!location) return { conflict: "This store is no longer in the system, so the count could not be saved. Ask your manager." };

  // Find or open the count this sheet belongs to.
  type CountRef = { id: string; status: string; location_id: string };
  let count = null as CountRef | null;
  if (body.countId) {
    const { data } = await db().from("inventory_stock_counts").select("id,status,location_id").eq("tenant_id", tenantId).eq("id", body.countId).maybeSingle();
    if (!data) return { conflict: "This count is no longer there, so your tallies were not applied. Check the counts list." };
    count = data as CountRef;
  } else if (body.sheetRef) {
    const { data } = await db().from("inventory_stock_counts").select("id,status,location_id").eq("tenant_id", tenantId).eq("client_ref", body.sheetRef).maybeSingle();
    count = (data as CountRef) ?? null;
  }
  if (count) {
    if (count.location_id !== body.locationId) return { conflict: "This count is for a different store, so your tallies were not applied." };
    if (count.status === "posted") return { conflict: "This count was already posted, so your tallies were not applied. Start a new count if you need one." };
    if (count.status === "completed") {
      return { conflict: "This count was already finished by someone else, so your tallies were not applied. Open it to see what was entered." };
    }
  }

  const itemIds = [...new Set(body.lines.map((l) => l.itemId))];
  const { data: knownItems } = itemIds.length
    ? await db().from("inventory_items").select("id").eq("tenant_id", tenantId).in("id", itemIds)
    : { data: [] as { id: string }[] };
  const known = new Set((knownItems ?? []).map((i) => i.id as string));

  if (!count) {
    if (!body.sheetRef && !args.clientRef) return { error: "This count has no reference." };
    const ref = body.sheetRef ?? args.clientRef!;
    const { data: created, error } = await db()
      .from("inventory_stock_counts")
      .insert({
        tenant_id: tenantId,
        location_id: body.locationId,
        started_by: args.userId,
        status: "in_progress",
        notes: body.notes?.trim() || "Counted on a device",
        client_ref: ref,
        offline_at: args.offlineAt ? args.offlineAt.toISOString() : null,
      })
      .select("id,status,location_id")
      .single();
    if (error || !created) {
      // Two saves of the same sheet racing: the other one made the count first.
      const { data: again } = await db().from("inventory_stock_counts").select("id,status,location_id").eq("tenant_id", tenantId).eq("client_ref", ref).maybeSingle();
      if (!again) return { error: error?.message ?? "Could not open the count." };
      count = again as CountRef;
    } else {
      count = created as CountRef;
      // Every item the store holds becomes a line, with today's level as the starting figure
      // (same as opening a count online). Lines the person tallied are set just below.
      const { data: levels } = await db().from("inventory_stock_levels").select("item_id,qty_on_hand").eq("tenant_id", tenantId).eq("location_id", body.locationId);
      if (levels?.length) {
        const { error: linesError } = await db().from("inventory_stock_count_lines").insert(
          levels.map((l) => ({ tenant_id: tenantId, count_id: count!.id, item_id: l.item_id, system_qty: l.qty_on_hand })),
        );
        if (linesError) return { error: linesError.message };
      }
    }
  }
  const countRow = count!;

  const { data: existing } = await db().from("inventory_stock_count_lines").select("id,item_id,system_qty,review_status").eq("count_id", countRow.id);
  const byItem = new Map((existing ?? []).map((l) => [l.item_id as string, l]));

  let flagged = 0;
  let skipped = 0;
  let applied = 0;
  for (const line of body.lines) {
    if (!known.has(line.itemId)) {
      skipped++;
      continue;
    }
    const countedAt = lineCountedAt(line.countedAt, args.clockSkewMs, now);
    const { data: level } = await db()
      .from("inventory_stock_levels")
      .select("qty_on_hand")
      .eq("tenant_id", tenantId)
      .eq("location_id", body.locationId)
      .eq("item_id", line.itemId)
      .maybeSingle();
    const live = level ? num(level.qty_on_hand) : 0;
    const atCount = stockAtCount(live, await movedAfter(service, tenantId, body.locationId, line.itemId, countedAt));

    const prior = byItem.get(line.itemId);
    const judged = judgeCountLine({ seenQty: line.seenQty, atCountQty: atCount, basisQty: prior ? num(prior.system_qty) : null });
    if (judged.needsReview) flagged++;
    const patch = {
      counted_qty: line.countedQty,
      seen_qty: line.seenQty,
      counted_at: countedAt.toISOString(),
      offline_at: args.offlineAt ? args.offlineAt.toISOString() : null,
      review_status: judged.needsReview ? "needs_review" : null,
      review_note: judged.note,
      reviewed_by: null,
      reviewed_at: null,
    };
    if (prior) {
      const { error } = await db().from("inventory_stock_count_lines").update(patch).eq("id", prior.id as string).eq("count_id", countRow.id);
      if (error) return { error: error.message };
    } else {
      // An item the store did not hold when the count opened: its starting figure is what the records say it was.
      const { error } = await db()
        .from("inventory_stock_count_lines")
        .insert({ tenant_id: tenantId, count_id: countRow.id, item_id: line.itemId, system_qty: atCount, ...patch });
      if (error) return { error: error.message };
    }
    applied++;
  }

  let completed = false;
  if (body.complete) {
    const { data: done } = await db()
      .from("inventory_stock_counts")
      .update({ status: "completed", updated_at: now.toISOString() })
      .eq("id", countRow.id)
      .eq("tenant_id", tenantId)
      .in("status", ["in_progress", "draft"])
      .select("id")
      .maybeSingle();
    completed = Boolean(done);
  }

  const result: CountSheetResult = { countId: countRow.id, lines: applied, flagged, skipped, completed };
  return { ok: true, entityType: "inventory_stock_count", entityId: countRow.id, result };
}

/** Saves a waste or receiving note as a draft. Nothing here moves stock. */
export async function saveDraft(args: {
  service: SupabaseClient;
  tenantId: string;
  userId: string;
  body: DraftBody;
  entityId: string;
  clientRef?: string;
  offlineAt: Date | null;
}): Promise<QueueableOutcome> {
  const { service, tenantId, body } = args;
  const db = () => service.schema("hotel");
  const { data: location } = await db().from("inventory_locations").select("id").eq("tenant_id", tenantId).eq("id", body.locationId).maybeSingle();
  if (!location) return { conflict: "This store is no longer in the system, so the note was not saved. Ask your manager." };

  const itemIds = body.kind === "waste" ? [body.itemId] : [...new Set(body.lines.map((l) => l.itemId))];
  const { data: items } = await db().from("inventory_items").select("id,name,is_active").eq("tenant_id", tenantId).in("id", itemIds);
  const found = new Map((items ?? []).map((i) => [i.id as string, i]));
  const missing = itemIds.find((id) => !found.has(id));
  if (missing) return { conflict: "An item on this note is no longer in the system, so it was not saved. Check the item list and enter it again." };

  const { kind, locationId, ...payload } = body;
  const { error } = await db().from("inventory_offline_drafts").insert({
    id: args.entityId,
    tenant_id: tenantId,
    kind,
    location_id: locationId,
    payload,
    client_ref: args.clientRef ?? null,
    offline_at: args.offlineAt ? args.offlineAt.toISOString() : null,
    created_by: args.userId,
  });
  if (error) {
    // The same note sent twice, racing: the first one won (primary key).
    if (error.code === "23505") return { duplicate: true, result: { id: args.entityId } };
    return { error: error.message };
  }
  return { ok: true, entityType: "inventory_offline_draft", entityId: args.entityId, result: { kind } };
}

export type InventoryDraft = {
  id: string;
  kind: "waste" | "receiving";
  locationId: string;
  locationName: string;
  payload: Record<string, unknown>;
  createdAt: string;
  offlineAt: string | null;
  createdByName: string | null;
};

export async function listOpenDrafts(service: SupabaseClient, tenantId: string, kind?: "waste" | "receiving"): Promise<InventoryDraft[]> {
  let query = service
    .schema("hotel")
    .from("inventory_offline_drafts")
    .select("id,kind,location_id,payload,created_at,offline_at,created_by")
    .eq("tenant_id", tenantId)
    .eq("status", "draft")
    .order("created_at", { ascending: true })
    .limit(200);
  if (kind) query = query.eq("kind", kind);
  const { data } = await query;
  const rows = data ?? [];
  if (!rows.length) return [];
  const { data: locations } = await service
    .schema("hotel")
    .from("inventory_locations")
    .select("id,name")
    .eq("tenant_id", tenantId)
    .in("id", [...new Set(rows.map((r) => r.location_id as string))]);
  const names = new Map((locations ?? []).map((l) => [l.id as string, l.name as string]));
  return rows.map((r) => ({
    id: r.id as string,
    kind: r.kind as "waste" | "receiving",
    locationId: r.location_id as string,
    locationName: names.get(r.location_id as string) ?? "Store",
    payload: (r.payload ?? {}) as Record<string, unknown>,
    createdAt: r.created_at as string,
    offlineAt: (r.offline_at as string) ?? null,
    createdByName: null,
  }));
}
