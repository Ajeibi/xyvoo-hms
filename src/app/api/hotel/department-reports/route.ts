import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { departmentsOf, reportDepartments, sendReport } from "@/lib/hms/manager/department-reports";

const Body = z.object({ slug: z.string().min(1), department: z.string().min(1).max(80), note: z.string().trim().max(1000).optional() });

/** POST /api/hotel/department-reports: a head of department sends today's report to the general manager. */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the note and try again." }, { status: 400 });
  const body = parsed.data;
  try {
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (auth.staffLevel === "staff") return NextResponse.json({ error: "Only the head of department sends the report." }, { status: 403 });
    const mine = departmentsOf(await reportDepartments(auth.service, auth.tenant.id), auth.departmentRoles);
    const department = mine.find((d) => d.key === body.department);
    if (!department) return NextResponse.json({ error: "That isn't your department." }, { status: 403 });
    const r = await sendReport(auth, department, body.note || null);
    return r.error ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[department-reports POST]", e);
    return NextResponse.json({ error: "Couldn't send the report. Try again." }, { status: 500 });
  }
}
