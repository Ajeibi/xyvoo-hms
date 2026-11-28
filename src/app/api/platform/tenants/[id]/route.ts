import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePlatformStaff } from "@/lib/platform/auth";
import { requestIp } from "@/lib/platform/staff";
import { deleteTenant } from "@/lib/platform/tenant-admin";

const Body = z.object({ confirm: z.string().trim().min(1, "Type the web address to confirm.") });

/**
 * DELETE /api/platform/tenants/<id> — owners only. Permanently deletes a hotel or store, all its
 * data, and the logins that belonged only to it. The body must carry the tenant's web address.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePlatformStaff("owner");
  if ("error" in auth) return NextResponse.json({ error: auth.error === "Forbidden" ? "Only an owner can delete a tenant." : auth.error }, { status: auth.status });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });

  const { id } = await params;
  const result = await deleteTenant(auth.staff, id, parsed.data.confirm, requestIp(req));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}
