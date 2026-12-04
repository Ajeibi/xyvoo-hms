import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { notificationVisibilityFilter } from "@/lib/hms/front-desk-ops";
import { getReadNotificationIds, markNotificationRead } from "@/lib/hms/notification-reads";
import { alertPath, groupsForRole, outletAlertFilter, roleGroupFilter } from "@/lib/hms/notification-catalogue";
import { hideMutedFilter, mutedInAppGroups } from "@/lib/hms/notification-preferences";

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });

  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let query = auth.service
    .schema("hotel")
    .from("notifications")
    .select("id,type,title,body,severity,created_at,entity_id")
    .eq("tenant_id", auth.tenant.id);

  const scopeFilter = notificationVisibilityFilter(auth.departmentRole);
  if (scopeFilter) query = query.or(scopeFilter);
  const roleFilter = roleGroupFilter(groupsForRole(auth.role, auth.departmentRoles));
  if (roleFilter) query = query.or(roleFilter);
  const outletFilter = outletAlertFilter(auth.role, auth.departmentRoles);
  if (outletFilter) query = query.or(outletFilter);
  const mutedFilter = hideMutedFilter(await mutedInAppGroups(auth.service, auth.tenant.id, auth.user.id));
  if (mutedFilter) query = query.or(mutedFilter);
  // A staff login hears only about what was given to them; their head of department hears about the team.
  if (auth.staffLevel === "staff" && auth.role !== "owner" && auth.role !== "admin") query = query.eq("assignee_user_id", auth.user.id);

  const { data, error } = await query.order("created_at", { ascending: false }).limit(30);

  if (error) return NextResponse.json({ error: "Could not load notifications." }, { status: 500 });

  const rows = data ?? [];
  const readIds = await getReadNotificationIds(
    auth.service,
    auth.tenant.id,
    auth.user.id,
    rows.map((n) => n.id),
  );

  const notifications = rows.map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    severity: n.severity,
    createdAt: n.created_at,
    read: readIds.has(n.id),
    href: alertPath(slug, n.type, n.entity_id as string | null),
  }));
  const unreadCount = notifications.filter((n) => !n.read).length;

  return NextResponse.json({ notifications, unreadCount });
}

const PatchSchema = z.object({
  slug: z.string().min(1),
  id: z.string().uuid(),
});

export async function PATCH(req: Request) {
  try {
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const result = await markNotificationRead(auth.service, auth.tenant.id, auth.user.id, body.id);
    if (!result.ok) return NextResponse.json({ error: "Update failed." }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
