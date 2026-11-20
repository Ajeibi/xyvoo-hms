import { NextResponse } from "next/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { hmsPwaEnabled } from "@/lib/hms/pwa/flag";
import { getHmsApp } from "@/lib/hms/pwa/apps";
import { buildHmsAppManifest } from "@/lib/hms/pwa/manifest";

/**
 * A department's web app manifest for one hotel. Public on purpose: browsers fetch it without
 * cookies. It holds only the department's branding and entry points, nothing private.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; dept: string }> }) {
  const { slug, dept } = await params;
  const app = getHmsApp(dept);
  const tenant = app && /^[a-z0-9-]{1,80}$/i.test(slug) ? await getHotelTenantBySlug(slug) : null;
  if (!app || !tenant || !hmsPwaEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json(buildHmsAppManifest(slug, app), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=300",
    },
  });
}
