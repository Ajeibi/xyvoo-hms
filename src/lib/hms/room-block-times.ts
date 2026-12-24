import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { syncHousekeepingTaskForManualRoomStatus } from "@/lib/hms/housekeeping-tasks";
import { setRoomStatus } from "@/lib/hms/room-status";

/**
 * Room blocks have a start and an end. This is the one place that acts on those times:
 *   - a block that has reached its start takes the room out of order (not when it was typed in);
 *   - a block that has passed its end is closed and the room goes to housekeeping.
 * It runs when a rooms board loads and in the hourly alerts job.
 *
 * `updated_at` older than `start_at` means "saved, but not started yet", so no extra column is needed.
 */

/** A start this close to now (or already past) counts as "now". */
const START_GRACE_MS = 60_000;

export type TimedBlock = {
  id: string;
  room_unit_id: string;
  block_type: string;
  start_at: string;
  end_at: string | null;
  updated_at: string;
};

export function blockStartsLater(startAt: string, now: Date): boolean {
  return new Date(startAt).getTime() > now.getTime() + START_GRACE_MS;
}

export function blockHasEnded(block: Pick<TimedBlock, "end_at">, now: Date): boolean {
  return Boolean(block.end_at) && new Date(block.end_at!).getTime() <= now.getTime();
}

/** The start time has come, but the room has not been taken out of order for this block yet. */
export function blockIsDueToStart(block: Pick<TimedBlock, "start_at" | "end_at" | "updated_at" | "block_type">, now: Date): boolean {
  if (block.block_type === "soft" || blockHasEnded(block, now)) return false;
  const start = new Date(block.start_at).getTime();
  return start <= now.getTime() && new Date(block.updated_at).getTime() < start - START_GRACE_MS;
}

/** Null when the times make sense, otherwise the message to show. */
export function blockTimesError(startAt: string | undefined, endAt: string | null | undefined, now: Date): string | null {
  if (!endAt) return null;
  const end = new Date(endAt).getTime();
  const start = startAt ? new Date(startAt).getTime() : now.getTime();
  if (end <= start) return "The end must be after the start.";
  if (end <= now.getTime()) return "The end has already passed. Pick a later time.";
  return null;
}

/**
 * After a block is lifted: the room goes back as "dirty" (nobody has cleaned it since), but only when it
 * is out of order and no other block that has started still holds it.
 */
export async function returnRoomAfterBlock(
  service: SupabaseClient,
  params: { tenantId: string; roomUnitId: string; actorUserId: string | null; now?: Date },
): Promise<{ returned: boolean }> {
  const now = params.now ?? new Date();
  const [{ data: unit }, { data: others }, { data: stay }] = await Promise.all([
    service.schema("hotel").from("room_units").select("room_code,status").eq("tenant_id", params.tenantId).eq("id", params.roomUnitId).maybeSingle(),
    service
      .schema("hotel")
      .from("room_blocks")
      .select("id")
      .eq("tenant_id", params.tenantId)
      .eq("room_unit_id", params.roomUnitId)
      .eq("active", true)
      .neq("block_type", "soft")
      .lte("start_at", now.toISOString())
      .limit(1),
    service
      .schema("hotel")
      .from("reservations")
      .select("id")
      .eq("tenant_id", params.tenantId)
      .eq("room_unit_id", params.roomUnitId)
      .eq("status", "checked_in")
      .limit(1),
  ]);
  if (!unit || unit.status !== "out_of_order" || others?.length || stay?.length) return { returned: false };
  const result = await setRoomStatus(service, {
    tenantId: params.tenantId,
    roomUnitId: params.roomUnitId,
    status: "dirty",
    actorUserId: params.actorUserId,
    roomCode: unit.room_code as string,
    previousStatus: unit.status as string,
  });
  if (result.ok) await syncHousekeepingTaskForManualRoomStatus(service, { tenantId: params.tenantId, roomUnitId: params.roomUnitId, roomStatus: "dirty" });
  return { returned: result.ok };
}

/** Starts and ends the hotel's timed blocks that have come due. Returns how many of each. */
export async function processDueRoomBlocks(
  service: SupabaseClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<{ started: number; ended: number }> {
  const totals = { started: 0, ended: 0 };
  const { data } = await service
    .schema("hotel")
    .from("room_blocks")
    .select("id,room_unit_id,block_type,start_at,end_at,updated_at")
    .eq("tenant_id", tenantId)
    .eq("active", true)
    .lte("start_at", now.toISOString());
  const blocks = (data ?? []) as TimedBlock[];
  const toStart = blocks.filter((b) => blockIsDueToStart(b, now));
  let toEnd = blocks.filter((b) => blockHasEnded(b, now));
  if (toEnd.length > 0) {
    // On a repair the end is only "expected back": the room returns when the work order is closed.
    const { data: orders } = await service
      .schema("hotel")
      .from("maintenance_work_orders")
      .select("room_block_id")
      .eq("tenant_id", tenantId)
      .in("room_block_id", toEnd.map((b) => b.id))
      .not("status", "in", "(completed,cancelled)");
    const held = new Set((orders ?? []).map((o) => o.room_block_id as string));
    toEnd = toEnd.filter((b) => !held.has(b.id));
  }
  for (const block of toEnd) {
    // Only one caller closes it, however many boards are open.
    const { data: closed } = await service
      .schema("hotel")
      .from("room_blocks")
      .update({ active: false, updated_at: now.toISOString() })
      .eq("tenant_id", tenantId)
      .eq("id", block.id)
      .eq("active", true)
      .select("id");
    if (!closed?.length) continue;
    totals.ended += 1;
    if (block.block_type !== "soft") await returnRoomAfterBlock(service, { tenantId, roomUnitId: block.room_unit_id, actorUserId: null, now });
    await writeAuditLog({
      tenantId,
      actorUserId: null,
      action: "room_unblocked",
      entityType: "room_unit",
      entityId: block.room_unit_id,
      after: { blockId: block.id, reason: "The block reached its end time" },
    });
  }

  for (const block of toStart) {
    const [{ data: unit }, { data: stay }] = await Promise.all([
      service.schema("hotel").from("room_units").select("room_code,status").eq("tenant_id", tenantId).eq("id", block.room_unit_id).maybeSingle(),
      service
        .schema("hotel")
        .from("reservations")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("room_unit_id", block.room_unit_id)
        .eq("status", "checked_in")
        .limit(1),
    ]);
    // A guest is still in the room: the block waits and starts once they leave.
    if (!unit || stay?.length) continue;
    const { data: claimed } = await service
      .schema("hotel")
      .from("room_blocks")
      .update({ updated_at: now.toISOString() })
      .eq("tenant_id", tenantId)
      .eq("id", block.id)
      .eq("active", true)
      .eq("updated_at", block.updated_at)
      .select("id");
    if (!claimed?.length) continue;
    totals.started += 1;
    if (unit.status === "out_of_order") continue;
    await setRoomStatus(service, {
      tenantId,
      roomUnitId: block.room_unit_id,
      status: "out_of_order",
      actorUserId: null,
      roomCode: unit.room_code as string,
      previousStatus: unit.status as string,
    });
  }
  return totals;
}

const CHECK_EVERY_MS = 60_000;
const lastChecked = new Map<string, number>();

/** For page loads: at most once a minute per hotel, and never the reason a page fails. */
export async function processDueRoomBlocksOnLoad(service: SupabaseClient, tenantId: string): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - (lastChecked.get(tenantId) ?? 0) < CHECK_EVERY_MS) return;
  lastChecked.set(tenantId, nowMs);
  try {
    await processDueRoomBlocks(service, tenantId, new Date(nowMs));
  } catch (e) {
    console.warn("[room blocks] could not process due blocks", tenantId, e);
  }
}
