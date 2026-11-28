import { NextResponse } from "next/server";
import { requirePlatformStaff } from "@/lib/platform/auth";
import { endSupport } from "@/lib/platform/tenant-admin";

/** POST /api/platform/support/end — the signed-in staff member leaves every tenant they're in as support. */
export async function POST() {
  const auth = await requirePlatformStaff("support");
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const ended = await endSupport(auth.staff);
  return NextResponse.json({ ok: true, ended });
}
