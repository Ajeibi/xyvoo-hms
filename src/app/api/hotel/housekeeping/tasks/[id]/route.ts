import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getHousekeepingCapabilities } from "@/lib/hms/housekeeping-rbac";
import { transitionHousekeepingTaskStatus } from "@/lib/hms/housekeeping-tasks";
import { runOfflineAction } from "@/lib/hms/offline-contract";
import { HK_MAX_ACTION_AGE_HOURS, hkMetaSchema, taskClash } from "@/lib/hms/housekeeping-offline";

const PatchSchema = hkMetaSchema.extend({
  slug: z.string().min(1),
  status: z.enum(["cleaning_in_progress", "cleaned"]),
});

/** Attendant status advance (dirty -> cleaning_in_progress -> cleaned). Inspection past
 * `cleaned` goes through the dedicated /inspect endpoint, which enforces separation of duties.
 * Offline-first contract (offline plan OF-3): a room that has already moved on is not an error. The later
 * status is just not applied and the answer says so ("adjusted", shown as info); a task that is gone is refused. */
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

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "hk-task-advance",
      endpoint: "/api/hotel/housekeeping/tasks/[id]",
      meta: body,
      maxAgeHours: HK_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const clash = await taskClash(auth.service, auth.tenant.id, id, body.status);
        if (clash?.kind === "gone") return { refused: clash.message, code: "conflict", status: 409 };
        if (clash) return { adjusted: clash.message, entityType: "housekeeping_task", entityId: id, result: { overtaken: true } };
        const result = await transitionHousekeepingTaskStatus(auth.service, {
          tenantId: auth.tenant.id,
          taskId: id,
          toStatus: body.status,
          actorUserId: auth.user.id,
        });
        if (!result.ok) return { refused: result.error, code: "conflict", status: 409 };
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
