import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { appForDepartmentRole } from "@/lib/hms/pwa/apps";
import { badgeCountFor } from "@/lib/hms/pwa/badge-counts";

/*
 * The number for the installed app's icon, for the signed-in person only. Never cached. The page asks
 * for it while open, and the service worker asks after a push arrives. `count: null` means this app
 * shows no number. Says nothing about guests or money.
 */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  const headers = { "Cache-Control": "no-store" };
  if (!/^[a-z0-9-]{1,80}$/i.test(slug)) return NextResponse.json({ error: "slug required" }, { status: 400, headers });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });

  const isOwnerOrAdmin = auth.role === "owner" || auth.role === "admin";
  const app = appForDepartmentRole(isOwnerOrAdmin && !auth.departmentRole ? null : auth.departmentRole);
  const count = app
    ? await badgeCountFor(auth.service, auth.tenant.id, app.id, { userId: auth.user.id, staffLevel: auth.staffLevel === "staff" ? "staff" : "hod", isOwnerOrAdmin })
    : null;
  return NextResponse.json({ count, app: app?.id ?? null }, { headers });
}
