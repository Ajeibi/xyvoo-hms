import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { countAttention, listAttention } from "@/lib/hms/attention";
import type { AttentionViewer } from "@/lib/hms/attention-rules";

/**
 * GET /api/hotel/attention?slug=…[&count=1] — the "Needs attention" items this person may see (offline plan
 * OF-5): what they did offline that the server flagged or refused, their department's when they are its
 * head, everything for a manager. `count=1` answers only the number still open (the header chip).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const viewer: AttentionViewer = {
    userId: auth.user.id,
    role: auth.role,
    departmentRole: auth.departmentRole,
    departmentRoles: auth.departmentRoles,
    staffLevel: auth.staffLevel,
  };
  const headers = { "Cache-Control": "no-store" };
  if (url.searchParams.get("count")) {
    return NextResponse.json({ open: await countAttention(auth.service, auth.tenant.id, viewer) }, { headers });
  }
  return NextResponse.json(await listAttention(auth.service, auth.tenant.id, viewer), { headers });
}
