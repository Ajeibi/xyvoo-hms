import { NextResponse } from "next/server";
import { z } from "zod";
import { authMaintenance, fail, isFailure, orderWorkCheck, requireOrderWork } from "@/lib/hms/maintenance-api";
import { OWN_ORDER_STATUSES } from "@/lib/hms/maintenance-rbac";
import { addComment, assignTechnician, changePriority, changeStatus, getWorkOrder, updateDetails } from "@/lib/hms/maintenance-orders";
import { adoptBlock, releaseRoomForOrder, takeRoomOutOfOrder } from "@/lib/hms/maintenance-rooms";
import { setLabour } from "@/lib/hms/maintenance-parts";
import { WO_PRIORITIES, WO_STATUSES } from "@/lib/hms/maintenance-shared";
import { MT_MAX_ACTION_AGE_HOURS, mtMetaSchema, mtPhotosSchema, storeMaintenancePhotos, workOrderActionApplied, workOrderConflictMessage } from "@/lib/hms/maintenance-offline";
import { runOfflineAction } from "@/lib/hms/offline-contract";

const Body = z.discriminatedUnion("action", [
  z.object({ slug: z.string().min(1), action: z.literal("comment"), text: z.string().min(1).max(2000) }),
  z.object({ slug: z.string().min(1), action: z.literal("assign"), technicianId: z.string().uuid().nullable() }),
  z.object({ slug: z.string().min(1), action: z.literal("priority"), priority: z.enum(WO_PRIORITIES) }),
  z.object({
    slug: z.string().min(1),
    action: z.literal("status"),
    status: z.enum(WO_STATUSES),
    holdReason: z.string().max(500).optional(),
    resolutionNotes: z.string().max(2000).optional(),
    labourMinutes: z.number().min(0).max(100000).optional(),
  }),
  z.object({
    slug: z.string().min(1),
    action: z.literal("details"),
    title: z.string().max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    category: z.string().max(80).nullable().optional(),
    locationText: z.string().max(200).nullable().optional(),
  }),
  z.object({ slug: z.string().min(1), action: z.literal("out_of_order"), expectedBackAt: z.string().optional() }),
  z.object({ slug: z.string().min(1), action: z.literal("release_room") }),
  z.object({ slug: z.string().min(1), action: z.literal("adopt_block"), blockId: z.string().uuid() }),
  z.object({ slug: z.string().min(1), action: z.literal("labour"), minutes: z.number().min(0).max(100000) }),
]);

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await authMaintenance(new URL(req.url).searchParams.get("slug"));
  if (isFailure(a)) return a;
  const detail = await getWorkOrder(a.auth.service, a.auth.tenant.id, id);
  if (!detail) return fail("Work order not found.", 404);
  return NextResponse.json(detail);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    // Anyone can add a note. A Maintenance Staff login may start, hold and complete its own order and log
    // labour on it (MX-5); everything else (assign, priority, cancel, reopen, details, rooms) is the HOD or a manager.
    const ownWork = body.action === "labour" || (body.action === "status" && OWN_ORDER_STATUSES.includes(body.status));
    const a = await authMaintenance(body.slug, body.action === "comment" ? "canReport" : ownWork ? "canWorkOwn" : "canManage");
    if (isFailure(a)) return a;
    if (ownWork) {
      const refused = await requireOrderWork(a, id);
      if (refused) return refused;
    }
    const { auth, actor } = a;
    const tenantId = auth.tenant.id;
    const db = auth.service;
    let result: { error: string | null; roomReleased?: boolean } = { error: null };

    switch (body.action) {
      case "comment":
        result = await addComment(db, tenantId, id, body.text, actor);
        break;
      case "assign":
        result = await assignTechnician(db, tenantId, id, body.technicianId, actor);
        break;
      case "priority":
        result = await changePriority(db, tenantId, id, body.priority, actor);
        break;
      case "status":
        result = await changeStatus(db, tenantId, id, body.status, actor, {
          holdReason: body.holdReason,
          resolutionNotes: body.resolutionNotes,
          labourMinutes: body.labourMinutes,
        });
        break;
      case "details":
        result = await updateDetails(db, tenantId, id, body, actor);
        break;
      case "out_of_order":
        result = await takeRoomOutOfOrder(db, tenantId, id, actor, { expectedBackAt: body.expectedBackAt });
        break;
      case "release_room": {
        const r = await releaseRoomForOrder(db, tenantId, id, actor);
        result = { error: r.released ? null : "There is no active room block on this order.", roomReleased: r.released };
        break;
      }
      case "adopt_block":
        result = await adoptBlock(db, tenantId, id, body.blockId, actor);
        break;
      case "labour":
        result = await setLabour(db, tenantId, id, body.minutes, actor);
        break;
    }
    if (result.error) return fail(result.error);
    return NextResponse.json({ ok: true, roomReleased: result.roomReleased ?? false });
  } catch (e) {
    if (e instanceof z.ZodError) return fail(e.issues[0]?.message ?? "Check the details and try again.");
    return fail("Could not update the work order.", 500);
  }
}

/**
 * POST: the actions a technician can queue on a device and send later (plan section 7). Every one carries a
 * clientRef (sent twice = done once), is refused when older than a day, stamps offline_at and writes the
 * `offline_action_synced` audit line. Clash rule (offline plan section 6): when the order was closed, cancelled or
 * given to someone else meanwhile, notes and photos are still saved but the status change is set aside and the
 * answer is "needs attention" for the head of Maintenance. An order that is gone is refused.
 * Assigning, priority, room blocks and parts are not here: they stay online only (PATCH and /parts).
 */
const QueuedBody = z
  .object({
    slug: z.string().min(1),
    clientRef: z.string().min(8),
    action: z.enum(["comment", "start", "hold", "complete"]),
    text: z.string().max(2000).optional(),
    holdReason: z.string().max(500).optional(),
    resolutionNotes: z.string().max(2000).optional(),
    labourMinutes: z.number().min(0).max(100000).optional(),
    photos: mtPhotosSchema,
  })
  .merge(mtMetaSchema.pick({ offlineAt: true, clockSkewMs: true }));

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = QueuedBody.parse(await req.json());
    // Start, hold and complete: the order's own technician (MX-5) or the HOD / a manager. Notes: anyone.
    const a = await authMaintenance(body.slug, body.action === "comment" ? "canReport" : "canWorkOwn");
    if (isFailure(a)) return a;
    // Who may work the order is checked inside the contract: an order given to someone else while this device
    // was offline is a clash (needs attention), not a refusal. A login with no technician link is refused.
    const work = body.action === "comment" ? "ok" : await orderWorkCheck(a, id);
    if (work === "missing") return fail("Work order not found.", 404);
    if (work === "not_linked") {
      return fail("Your login isn't linked to a technician yet. Ask the head of Maintenance to link it in Maintenance settings.", 403);
    }
    const { auth, actor } = a;
    const tenantId = auth.tenant.id;
    const db = auth.service;

    const out = await runOfflineAction({
      service: db,
      tenantId,
      userId: auth.user.id,
      kind: `maintenance-${body.action}`,
      endpoint: "/api/hotel/maintenance/work-orders/[id]",
      meta: { clientRef: body.clientRef, offlineAt: body.offlineAt, clockSkewMs: body.clockSkewMs },
      maxAgeHours: MT_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        if (await workOrderActionApplied(db, tenantId, body.clientRef)) return { duplicate: true, result: { id } };
        const conflict = await workOrderConflictMessage(db, tenantId, id, body.action === "comment" ? "note" : body.action);
        if (conflict?.startsWith("This work order is no longer there")) return { refused: conflict, code: "conflict", status: 409 };
        const extras = { clientRef: body.clientRef, offlineAt: ctx.offlineAt ?? undefined };

        if (body.action === "comment") {
          const text = body.text?.trim() || (body.photos?.length ? "Photo added" : "");
          if (!text) return { refused: "Write a note first." };
          const stored = await storeMaintenancePhotos(db, tenantId, id, body.photos);
          if ("error" in stored) return { refused: stored.error };
          const r = await addComment(db, tenantId, id, text, actor, { ...extras, photos: stored.urls });
          if (r.error) return { refused: r.error };
          if (r.duplicate) return { duplicate: true, result: { id } };
          return { ok: true, entityType: "maintenance_work_order", entityId: id };
        }

        if (body.action === "complete" && !body.resolutionNotes?.trim()) return { refused: "Say what was done to fix it." };
        if (body.action === "hold" && !body.holdReason?.trim()) return { refused: "Say why it is on hold (for example, waiting for a part)." };
        const stored = await storeMaintenancePhotos(db, tenantId, id, body.photos);
        if ("error" in stored) return { refused: stored.error };

        const clash = conflict ?? (work === "not_yours" ? "This order was given to someone else, so your update was not applied." : null);
        if (clash) {
          // Keep what the technician wrote and photographed; set the status change aside for the head of Maintenance.
          const said = body.action === "complete" ? body.resolutionNotes?.trim() : body.action === "hold" ? body.holdReason?.trim() : "";
          const label = body.action === "complete" ? "Marked done offline" : body.action === "hold" ? "Put on hold offline" : "Started offline";
          const note = `${label} (not applied)${said ? `: ${said}` : "."}${body.labourMinutes ? ` Labour: ${body.labourMinutes} min.` : ""}`;
          const r = await addComment(db, tenantId, id, note, actor, { ...extras, photos: stored.urls });
          if (r.duplicate) return { duplicate: true, result: { id } };
          return {
            needsAttention: `${clash} Your notes and photos were saved on the order.`,
            entityType: "maintenance_work_order",
            entityId: id,
            result: { setAside: true },
          };
        }
        const to = body.action === "start" ? "in_progress" : body.action === "hold" ? "on_hold" : "completed";
        const r = await changeStatus(db, tenantId, id, to, actor, {
          holdReason: body.holdReason,
          resolutionNotes: body.resolutionNotes,
          labourMinutes: body.labourMinutes,
          extras,
        });
        if (r.error) return { refused: r.error, code: "conflict", status: 409 };
        if (stored.urls.length) await addComment(db, tenantId, id, "Photo added", actor, { photos: stored.urls });
        return { ok: true, entityType: "maintenance_work_order", entityId: id, result: { roomReleased: r.roomReleased ?? false } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) return fail(e.issues[0]?.message ?? "Check the details and try again.");
    return fail("Could not update the work order.", 500);
  }
}
