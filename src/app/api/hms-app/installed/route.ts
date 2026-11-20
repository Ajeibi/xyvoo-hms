import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { isHmsAppId } from "@/lib/hms/pwa/apps";

const Body = z.object({ slug: z.string().min(1).max(80), appId: z.string().refine(isHmsAppId), platform: z.enum(["android", "ios", "windows", "mac", "linux", "other"]).default("other") });

/** The `appinstalled` beacon. Anonymous: hotel, app and platform only. Never fails the page. */
export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const tenant = await getHotelTenantBySlug(body.slug);
    if (!tenant) return NextResponse.json({ ok: true });
    await createServerSupabaseClient().schema("hotel").from("app_devices").insert({ tenant_id: tenant.id, app_id: body.appId, platform: body.platform });
  } catch {
    // The install already happened; recording it is best effort.
  }
  return NextResponse.json({ ok: true });
}
