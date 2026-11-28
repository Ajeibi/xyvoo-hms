import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePlatformStaff } from "@/lib/platform/auth";
import { requestIp } from "@/lib/platform/staff";
import { startSupport } from "@/lib/platform/tenant-admin";

const Body = z.object({ reason: z.string().trim().min(5, "Say why you need support access (at least 5 characters).").max(300) });

/** POST /api/platform/tenants/<id>/support — admins and owners open a hotel or store as support. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePlatformStaff("admin");
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });

  const { id } = await params;
  const result = await startSupport(auth.staff, id, parsed.data.reason, requestIp(req));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ redirectTo: result.redirectTo });
}
