import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { transitionHousekeepingTaskStatus } from "@/lib/hms/housekeeping-tasks";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema, taskConflictMessage } from "@/lib/hms/housekeeping-offline";

const PatchSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  status: z.enum(["cleaning_in_progress", "cleaned"]),
});

/** Attendant status advance (dirty -> cleaning_in_progress -> cleaned). Inspection past
 * `cleaned` goes through the dedicated /inspect endpoint, which enforces separation of duties. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    // Any Housekeeping-department member (attendant or supervisor) can advance a task they can see.
    const caps = getHousekeepingCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canAccess) {
      return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    }

    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "hk-task-advance",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        // A queued action finds the room already moved on by someone else: nothing is applied, a person decides.
        if (body.clientRef) {
          const conflict = await taskConflictMessage(auth.service, auth.tenant.id, id, body.status);
          if (conflict) return { conflict };
        }
        const result = await transitionHousekeepingTaskStatus(auth.service, {
          tenantId: auth.tenant.id,
          taskId: id,
          toStatus: body.status,
          actorUserId: auth.user.id,
        });
        if (!result.ok) return body.clientRef ? { conflict: result.error } : { error: result.error };
        if (ctx.tookOffline && ctx.offlineAt) {
          await auth.service.schema("hotel").from("housekeeping_tasks").update({ offline_at: ctx.offlineAt.toISOString() }).eq("id", id);
        }
        return { ok: true, entityType: "housekeeping_task", entityId: id };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[housekeeping task PATCH]", e);
    return NextResponse.json({ error: "Failed to update task." }, { status: 500 });
  }
}

/** The offline outbox only POSTs, so the same advance is reachable by POST. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return PATCH(req, ctx);
}
