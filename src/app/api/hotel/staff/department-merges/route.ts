import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { departmentMergesAvailable, loadDepartmentMerges, saveDepartmentMerges } from "@/lib/hms/department-merges-store";
import { isMergeableDepartment, mergeWarnings, normalizeMerges } from "@/lib/hms/department-merges";
import { recordAudit } from "@/lib/hms/audit";
import { loadOutlets, outletInfos } from "@/lib/hms/outlets";
import { outletIdFromKey } from "@/lib/hms/outlet-keys";

/*
 * The hotel's department merges (host department also handles absorbed ones). Owner and admin only.
 * Saving changes access at once for everyone it touches; nothing is deleted, and past work keeps the
 * person and department it was done under.
 */

const MergeSchema = z.object({ host: z.string().refine(isMergeableDepartment, "Unknown department."), absorbed: z.string().refine(isMergeableDepartment, "Unknown department.") });

const PutSchema = z.object({
  slug: z.string().min(1),
  merges: z.array(MergeSchema).max(200),
  /** Logins sitting in a department that is now handled by another: move them under their host. The rest keep their own login. */
  moves: z.array(z.object({ userId: z.string().uuid(), toDepartment: z.string().refine(isMergeableDepartment) })).max(500).default([]),
});

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isAdminLikeRole(auth.role)) return NextResponse.json({ error: "Only an owner or admin can view this." }, { status: 403 });

  const [merges, available, logins, outlets] = await Promise.all([
    loadDepartmentMerges(auth.tenant.id, auth.service),
    departmentMergesAvailable(auth.service),
    getDepartmentLoginsForTenant(auth.tenant.id, { includeSuspended: false }),
    loadOutlets(auth.tenant.id, auth.service),
  ]);
  return NextResponse.json({ merges, available, outlets: outletInfos(outlets), logins: logins.map((l) => ({ userId: l.userId, fullName: l.fullName, departmentRole: l.departmentRole, staffLevel: l.staffLevel })) });
}

export async function PUT(req: Request) {
  try {
    const body = PutSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdminLikeRole(auth.role)) return NextResponse.json({ error: "Only an owner or admin can change this." }, { status: 403 });

    const next = normalizeMerges(body.merges);
    // A point of sale in a merge must be one of this hotel's.
    const ownOutletIds = new Set((await loadOutlets(auth.tenant.id, auth.service)).map((o) => o.id));
    const foreign = [...next.flatMap((m) => [m.host, m.absorbed]), ...body.moves.map((m) => m.toDepartment)].find((d) => {
      const id = outletIdFromKey(d);
      return id !== null && !ownOutletIds.has(id);
    });
    if (foreign) return NextResponse.json({ error: "Unknown point of sale." }, { status: 400 });
    const result = await saveDepartmentMerges(auth.service, auth.tenant.id, auth.user.id, next);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    // Moves: only a login whose department is now handled by the department it is moved to.
    const moved: { userId: string; from: string; to: string }[] = [];
    for (const move of body.moves) {
      const { data: row } = await auth.service
        .schema("hotel")
        .from("memberships")
        .select("department_role, role")
        .eq("tenant_id", auth.tenant.id)
        .eq("user_id", move.userId)
        .maybeSingle();
      const from = typeof row?.department_role === "string" ? row.department_role : null;
      if (!row || !from || row.role === "owner" || !next.some((m) => m.host === move.toDepartment && m.absorbed === from)) continue;
      const { error } = await auth.service
        .schema("hotel")
        .from("memberships")
        .update({ department_role: move.toDepartment })
        .eq("tenant_id", auth.tenant.id)
        .eq("user_id", move.userId);
      if (!error) moved.push({ userId: move.userId, from, to: move.toDepartment });
    }

    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "department_merges_changed",
      entityType: "department_merges",
      before: { removed: result.removed },
      after: { added: result.added, merges: result.merges, moved, warnings: mergeWarnings(result.merges).map((w) => w.message) },
    });
    for (const m of moved) {
      await recordAudit(auth.service, {
        tenantId: auth.tenant.id,
        action: "staff_login_moved_department",
        entityType: "staff_login",
        entityId: m.userId,
        before: { department_role: m.from },
        after: { department_role: m.to },
      });
    }

    return NextResponse.json({ ok: true, merges: result.merges, moved: moved.length });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    }
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
