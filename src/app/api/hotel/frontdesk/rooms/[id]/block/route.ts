import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { ROOM_BOARD_SECTIONS } from "@/lib/hms/department-access";
import { writeAuditLog, emitNotification } from "@/lib/hms/front-desk-ops";
import { getRoomsCapabilities } from "@/lib/hms/rooms-rbac";
import { setRoomStatus } from "@/lib/hms/room-status";
import { blockStartsLater, blockTimesError, returnRoomAfterBlock } from "@/lib/hms/room-block-times";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createWorkOrder, type Actor } from "@/lib/hms/maintenance-orders";
import { adoptBlock, detachBlockFromOrders } from "@/lib/hms/maintenance-rooms";

const PostSchema = z.object({
  slug: z.string().min(1),
  blockType: z.enum(["temporary", "permanent", "soft", "maintenance_hold"]).default("temporary"),
  reason: z.string().min(1).max(200),
  startAt: z.string().datetime().optional(),
  endAt: z.string().datetime().nullable().optional(),
  notes: z.string().max(1000).optional(),
  /** Maintenance hold only: also raise a work order that holds this block, so completing it lifts the block. */
  raiseWorkOrder: z.boolean().optional(),
});

/**
 * Raises the Maintenance work order for a maintenance-hold block and links the block to it, in
 * the same request, so the room is never out of order with nobody on the repair. The block's id
 * is the order's reference, so a retried request finds the same order. A failure here does not
 * undo the block: the room really is out of order, and the Maintenance dashboard lists blocks
 * with no order so someone can still pick it up.
 */
async function raiseOrderForBlock(
  service: SupabaseClient,
  tenantId: string,
  roomUnitId: string,
  blockId: string,
  reason: string,
  notes: string | null,
  actor: Actor,
): Promise<{ woNumber: string | null; error: string | null }> {
  const created = await createWorkOrder(service, {
    tenantId,
    title: reason,
    description: [notes?.trim() || null, "Raised by the front desk when the room was blocked."].filter(Boolean).join("\n"),
    // A room that can't be sold costs money every night, so it starts high, not normal.
    priority: "high",
    source: "front_desk",
    roomUnitId,
    externalRef: blockId,
    actor,
  });
  if (created.error || !created.workOrder) return { woNumber: null, error: created.error ?? "Could not raise the work order." };
  if (!created.workOrder.roomBlockId) {
    const adopted = await adoptBlock(service, tenantId, created.workOrder.id, blockId, actor);
    if (adopted.error) return { woNumber: created.workOrder.woNumber, error: adopted.error };
  }
  return { woNumber: created.workOrder.woNumber, error: null };
}

const PatchSchema = z.object({
  slug: z.string().min(1),
  blockId: z.string().uuid(),
  active: z.boolean().optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ROOM_BOARD_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getRoomsCapabilities(auth.role);
    if (!caps.canBlockRoom) {
      return NextResponse.json({ error: "Not allowed to block rooms." }, { status: 403 });
    }

    const now = new Date();
    const timesError = blockTimesError(body.startAt, body.endAt, now);
    if (timesError) return NextResponse.json({ error: timesError }, { status: 400 });
    // A block for later leaves the room as it is; it goes out of order when the start time comes.
    const upcoming = Boolean(body.startAt && blockStartsLater(body.startAt, now));

    const { data: unit } = await auth.service
      .schema("hotel")
      .from("room_units")
      .select("room_code,status")
      .eq("tenant_id", auth.tenant.id)
      .eq("id", id)
      .maybeSingle();
    if (!unit) return NextResponse.json({ error: "Room not found." }, { status: 404 });

    const { data, error } = await auth.service
      .schema("hotel")
      .from("room_blocks")
      .insert({
        tenant_id: auth.tenant.id,
        room_unit_id: id,
        block_type: body.blockType,
        reason: body.reason,
        start_at: upcoming || (body.startAt && new Date(body.startAt) < now) ? body.startAt : now.toISOString(),
        end_at: body.endAt ?? null,
        notes: body.notes ?? null,
        created_by: auth.user.id,
        active: true,
        updated_at: now.toISOString(),
      })
      .select("id")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    // The block is saved; what follows from it doesn't have to wait in line.
    const setStatus = async () => {
      if (body.blockType === "soft" || upcoming) return;
      await setRoomStatus(auth.service, {
        tenantId: auth.tenant.id,
        roomUnitId: id,
        status: "out_of_order",
        actorUserId: auth.user.id,
        roomCode: unit?.room_code,
        previousStatus: unit?.status,
      });
    };

    const writeLog = () => writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "room_blocked",
      entityType: "room_unit",
      entityId: id,
      after: { blockId: data.id, blockType: body.blockType, reason: body.reason, ...(body.startAt ? { startAt: body.startAt } : {}), ...(body.endAt ? { endAt: body.endAt } : {}) },
    });

    const tellStaff = () => emitNotification({
      tenantId: auth.tenant.id,
      type: "room_blocked",
      title: upcoming ? "Room block planned" : "Room blocked",
      body: `Room ${unit?.room_code ?? id}: ${body.reason}`,
      severity: "warning",
      entityType: "room_unit",
      entityId: id,
    });

    const raiseOrder = async () => {
      if (body.blockType !== "maintenance_hold" || !body.raiseWorkOrder) return null;
      const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
      const name = (typeof meta.full_name === "string" && meta.full_name) || auth.user.email || null;
      return raiseOrderForBlock(
        auth.service,
        auth.tenant.id,
        id,
        data.id as string,
        body.reason,
        body.notes ?? null,
        { userId: auth.user.id, name },
      );
    };
    const [, , , workOrder] = await Promise.all([setStatus(), writeLog(), tellStaff(), raiseOrder()]);

    return NextResponse.json({
      ok: true,
      blockId: data.id,
      workOrderNumber: workOrder?.woNumber ?? null,
      workOrderError: workOrder?.error ?? null,
    });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Block failed." }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ROOM_BOARD_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getRoomsCapabilities(auth.role);
    if (!caps.canBlockRoom) {
      return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.active !== undefined) updates.active = body.active;

    const { data: block } = await auth.service
      .schema("hotel")
      .from("room_blocks")
      .select("block_type,start_at")
      .eq("tenant_id", auth.tenant.id)
      .eq("room_unit_id", id)
      .eq("id", body.blockId)
      .maybeSingle();
    if (!block) return NextResponse.json({ error: "Block not found." }, { status: 404 });

    await auth.service
      .schema("hotel")
      .from("room_blocks")
      .update(updates)
      .eq("tenant_id", auth.tenant.id)
      .eq("room_unit_id", id)
      .eq("id", body.blockId);

    if (body.active === false) {
      // Undo what the block did: an out-of-order room goes to housekeeping, unless another block
      // still holds it. A block that never started changed nothing, so nothing is undone.
      const started = block.block_type !== "soft" && new Date(block.start_at) <= new Date();
      const returnRoom = started
        ? returnRoomAfterBlock(auth.service, { tenantId: auth.tenant.id, roomUnitId: id, actorUserId: auth.user.id })
        : null;

      const writeLog = writeAuditLog({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "room_unblocked",
        entityType: "room_unit",
        entityId: id,
        after: { blockId: body.blockId },
      });

      // A work order holding this block lets go of it but stays open: the repair may not be done.
      const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
      const name = (typeof meta.full_name === "string" && meta.full_name) || auth.user.email || null;
      const releaseOrders = detachBlockFromOrders(auth.service, auth.tenant.id, body.blockId, { userId: auth.user.id, name });
      // None of these waits on another, so they run together.
      await Promise.all([returnRoom, writeLog, releaseOrders]);
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Update failed." }, { status: 500 });
  }
}
