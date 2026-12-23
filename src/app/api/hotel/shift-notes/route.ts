import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { departmentsForRoles, isShiftDepartment } from "@/lib/hms/shifts/departments";
import { openShiftId } from "@/lib/hms/shifts/till-shift";
import { listDepartmentNotes } from "@/lib/hms/shifts/handover";

/**
 * Handover notes per department.
 * GET   ?slug=&department=          that department's notes (open and recently resolved)
 * POST  { slug, body, priority, department? }   a note for the next shift (front desk when no department is given)
 * PATCH { slug, id, resolved?, body? }
 * People write and read their own departments' notes; owners, admins and managers any department's.
 */

const PostSchema = z.object({
  slug: z.string().min(1),
  body: z.string().min(1).max(2000),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  department: z.string().min(1).default("frontdesk"),
});

const PatchSchema = z.object({
  slug: z.string().min(1),
  id: z.string().uuid(),
  resolved: z.boolean().optional(),
  body: z.string().min(1).max(2000).optional(),
});

type Auth = Exclude<Awaited<ReturnType<typeof requireHotelApiMember>>, { error: unknown }>;

/** Whether this person may see and write a department's notes. The front desk's stay open to everyone at the desk. */
function mayUse(auth: Auth, department: string): boolean {
  if (hasFullHotelAccess(auth.role, auth.departmentRole)) return true;
  const own = departmentsForRoles(auth.departmentRoles) as string[];
  if (own.includes(department)) return true;
  // Before departments, every member left front desk notes from the board; keep that.
  return department === "frontdesk" && own.length === 0;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const department = url.searchParams.get("department") ?? "frontdesk";
  const auth = await requireHotelApiMember(url.searchParams.get("slug") ?? "");
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isShiftDepartment(department)) return NextResponse.json({ error: "That department doesn't work in shifts." }, { status: 400 });
  if (!mayUse(auth, department)) return NextResponse.json({ error: "You don't work in that department." }, { status: 403 });
  const notes = await listDepartmentNotes(auth.service, auth.tenant.id, { departments: [department], sinceDays: 7 });
  return NextResponse.json({ notes });
}

export async function POST(req: Request) {
  try {
    const body = PostSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isShiftDepartment(body.department)) return NextResponse.json({ error: "That department doesn't work in shifts." }, { status: 400 });
    if (!mayUse(auth, body.department)) return NextResponse.json({ error: "You don't work in that department." }, { status: 403 });

    const row = {
      tenant_id: auth.tenant.id,
      author_user_id: auth.user.id,
      body: body.body,
      priority: body.priority,
      department: body.department,
      staff_shift_id: await openShiftId(auth.service, auth.tenant.id, auth.user.id),
    };
    let { data, error } = await auth.service.schema("hotel").from("shift_notes").insert(row).select("id").single();
    if (error && /department|staff_shift_id/.test(error.message) && body.department === "frontdesk") {
      // Before the shift reports migration: the old front desk note.
      const { department: _d, staff_shift_id: _s, ...old } = row;
      ({ data, error } = await auth.service.schema("hotel").from("shift_notes").insert(old).select("id").single());
    }

    if (error || !data) return NextResponse.json({ error: "Could not save note." }, { status: 500 });

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "shift_note_created",
      entityType: "shift_note",
      entityId: data.id,
      after: { department: body.department },
    });

    return NextResponse.json({ ok: true, id: data.id });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = PatchSchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const { data: note } = await auth.service.schema("hotel").from("shift_notes").select("*").eq("id", body.id).eq("tenant_id", auth.tenant.id).maybeSingle();
    if (!note) return NextResponse.json({ error: "Note not found." }, { status: 404 });
    if (!mayUse(auth, (note.department as string | undefined) ?? "frontdesk")) return NextResponse.json({ error: "You don't work in that department." }, { status: 403 });

    const patch: Record<string, unknown> = {};
    if (body.resolved !== undefined) {
      patch.resolved_at = body.resolved ? new Date().toISOString() : null;
    }
    if (body.body !== undefined) patch.body = body.body;

    const { error } = await auth.service
      .schema("hotel")
      .from("shift_notes")
      .update(patch)
      .eq("id", body.id)
      .eq("tenant_id", auth.tenant.id);

    if (error) return NextResponse.json({ error: "Update failed." }, { status: 500 });

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "shift_note_updated",
      entityType: "shift_note",
      entityId: body.id,
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
