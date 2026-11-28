import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { isHmsAppId } from "@/lib/hms/pwa/apps";
import { recordDevice } from "@/lib/hms/pwa/devices";

const Body = z.object({
  slug: z.string().min(1).max(80),
  appId: z.string().refine(isHmsAppId),
  platform: z.enum(["android", "ios", "windows", "mac", "linux", "other"]).default("other"),
  deviceId: z.string().max(40).nullish(),
  label: z.string().max(80).nullish(),
});

/** The `appinstalled` beacon. Anonymous: hotel, app, platform and a random device id. Never fails the page. */
export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const tenant = await getHotelTenantBySlug(body.slug);
    if (!tenant) return NextResponse.json({ ok: true });
    await recordDevice(createServerSupabaseClient(), { tenantId: tenant.id, appId: body.appId, deviceId: body.deviceId ?? null, platform: body.platform, label: body.label, seen: true });
  } catch {
    // The install already happened; recording it is best effort.
  }
  return NextResponse.json({ ok: true });
}
