import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { resolveEffectiveUser } from "@/lib/hms/active-person";
import { readHotelMembership } from "@/lib/hms/membership-role";
import { recordAudit } from "@/lib/hms/audit";
import { hmsPwaEnabled } from "@/lib/hms/pwa/flag";
import { devicePinList } from "@/lib/hms/offline-pins";

/*
 * Offline PINs for one device (offline plan OF-8). The app fetches this on each sync while signed in and keeps it
 * with its other saved data, so it is emptied on sign-out, suspension and device removal like the rest.
 *   GET   ?slug&d=<device id>  the PIN checks the device may hold (never the PINs, never the stored hashes)
 *   POST  { slug, d, failed: [{ userId|null, at }] }  wrong PINs typed while offline, for the activity log
 */

const headers = { "Cache-Control": "no-store" };
const deviceIdOk = (d: string | null): d is string => Boolean(d && /^[a-zA-Z0-9-]{8,80}$/.test(d));

async function signedIn(slug: string) {
  if (!hmsPwaEnabled() || !/^[a-z0-9-]{1,80}$/i.test(slug)) return null;
  const user = await getSessionUser();
  const tenant = user ? await getHotelTenantBySlug(slug) : null;
  if (!user || !tenant) return null;
  const service = createServerSupabaseClient();
  const own = await readHotelMembership(service, tenant.id, user.id);
  if (!own || own.status === "suspended") return null;
  return { user, tenant, service, own };
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const deviceId = params.get("d");
  const ctx = await signedIn(params.get("slug") ?? "");
  if (!ctx || !deviceIdOk(deviceId)) return NextResponse.json({ error: "Not found" }, { status: 404, headers });

  const effective = await resolveEffectiveUser(ctx.tenant.id, ctx.user.id);
  const acting = effective.userId === ctx.user.id ? ctx.own : await readHotelMembership(ctx.service, ctx.tenant.id, effective.userId);
  const list = await devicePinList(ctx.service, {
    tenantId: ctx.tenant.id,
    sessionUserId: ctx.user.id,
    deviceId,
    acting: {
      userId: effective.userId,
      department: acting?.departmentRole ?? null,
      role: acting?.role ?? "staff",
      staffLevel: acting?.staffLevel ?? "staff",
    },
  });
  // Before migration 20270114100000 there is nothing to hand out; the app then just doesn't offer offline PINs.
  if (!list) return NextResponse.json({ ready: false }, { headers });
  return NextResponse.json({ ready: true, ...list }, { headers });
}

const Report = z.object({
  slug: z.string().min(1),
  d: z.string().min(8).max(80),
  failed: z.array(z.object({ userId: z.string().uuid().nullable(), at: z.string().max(40) })).max(50),
  locked: z.boolean().optional(),
});

export async function POST(req: Request) {
  try {
    const body = Report.parse(await req.json());
    const ctx = await signedIn(body.slug);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404, headers });
    for (const miss of body.failed) {
      await recordAudit(ctx.service, {
        tenantId: ctx.tenant.id,
        action: "offline_pin_failed",
        entityType: "pin",
        entityId: miss.userId,
        actor: { userId: ctx.user.id, name: null },
        after: { deviceId: body.d, at: miss.at },
      });
    }
    if (body.locked) {
      await recordAudit(ctx.service, { tenantId: ctx.tenant.id, action: "offline_pin_locked", entityType: "device", actor: { userId: ctx.user.id, name: null }, after: { deviceId: body.d } });
    }
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: "Invalid input." }, { status: 400, headers });
    return NextResponse.json({ error: "Unable to save." }, { status: 500, headers });
  }
}
