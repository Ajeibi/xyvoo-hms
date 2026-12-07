import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { transitionHousekeepingTaskStatus } from "@/lib/hms/housekeeping-tasks";
import { createHousekeepingSupplyRequisition, postHousekeepingConsumption } from "@/lib/hms/housekeeping-inventory";
import { runOfflineAction } from "@/lib/hms/offline-contract";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema, taskClash } from "@/lib/hms/housekeeping-offline";

const LineSchema = z.object({ itemId: z.string().uuid(), qty: z.number().min(0).max(9999) });

const PostSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  lines: z.array(LineSchema).default([]),
  missingLines: z.array(LineSchema).default([]),
});

/**
 * Completes a cleaning task (dirty/cleaning_in_progress -> cleaned) while, in the same
 * action, posting par-based supply consumption to Inventory's ledger (HK-25) and raising a
 * requisition for anything flagged missing (HK-26). Consumption/requisition problems are
 * reported but never block the room from being marked cleaned.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canClean) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const warnings: string[] = [];
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "hk-task-complete",
      endpoint: "/api/hotel/housekeeping/tasks/[id]/complete",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        // Check first, so a room someone else already cleaned never has supplies posted twice.
        // Overtaken: nothing is applied and the answer says so (info only). Gone: refused.
        const clash = await taskClash(auth.service, auth.tenant.id, id, "cleaned");
        if (clash?.kind === "gone") return { refused: clash.message, code: "conflict", status: 409 };
        if (clash) return { adjusted: clash.message, entityType: "housekeeping_task", entityId: id, result: { overtaken: true } };

        if (body.lines.length > 0) {
          const consumption = await postHousekeepingConsumption(auth.service, {
            tenantId: auth.tenant.id,
            taskId: id,
            performedBy: auth.user.id,
            lines: body.lines,
          });
          warnings.push(...consumption.errors);
        }

        if (body.missingLines.length > 0) {
          const supplyRequest = await createHousekeepingSupplyRequisition(auth.service, {
            tenantId: auth.tenant.id,
            requestedBy: auth.user.id,
            notes: `Flagged missing while completing housekeeping task ${id}.`,
            lines: body.missingLines,
          });
          if (!supplyRequest.ok) warnings.push(supplyRequest.error);
        }

        const result = await transitionHousekeepingTaskStatus(auth.service, {
          tenantId: auth.tenant.id,
          taskId: id,
          toStatus: "cleaned",
          actorUserId: auth.user.id,
        });
        if (!result.ok) return { refused: result.error, code: "conflict", status: 409 };
        if (ctx.tookOffline && ctx.offlineAt) {
          await auth.service.schema("hotel").from("housekeeping_tasks").update({ offline_at: ctx.offlineAt.toISOString() }).eq("id", id);
        }
        return { ok: true, entityType: "housekeeping_task", entityId: id, result: { warnings } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping task complete]", e);
    return NextResponse.json({ error: "Failed to complete task." }, { status: 500 });
  }
}
