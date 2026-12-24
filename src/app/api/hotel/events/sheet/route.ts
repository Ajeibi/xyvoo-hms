import { z } from "zod";
import { bodyOf, eventRoute } from "@/lib/hms/events/api";
import { eventDepartmentsFor, markSeen, setTaskDone } from "@/lib/hms/events/work";

/** POST /api/hotel/events/sheet - a department says it has seen the sheet or finished a task. Never answers with a price. */
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("seen"), eventId: z.string().uuid() }),
  z.object({ action: z.literal("task"), eventId: z.string().uuid(), taskId: z.string().uuid(), done: z.boolean() }),
]);

export async function POST(req: Request) {
  const body = await bodyOf(req);
  return eventRoute(body.slug, ["events", "events-sheet"], async (ctx, auth) => {
    const p = Body.parse(body);
    const departments = eventDepartmentsFor({ role: auth.role, departmentRoles: auth.departmentRoles });
    if (p.action === "seen") await markSeen(ctx, p.eventId, departments);
    else await setTaskDone(ctx, p.eventId, p.taskId, p.done, departments);
    return {};
  });
}
