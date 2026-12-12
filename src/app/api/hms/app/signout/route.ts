import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { readHotelMembership } from "@/lib/hms/membership-role";
import { actorDisplayName } from "@/lib/hms/attribution";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { recordAttention } from "@/lib/hms/attention";
import { recordAudit } from "@/lib/hms/audit";
import { finishSignOut, pendingSignOut } from "@/lib/hms/pwa/devices";
import { rateLimit } from "@/lib/rate-limit";

/*
 * Before a device signs out with changes it hasn't sent (offline plan OF-11, section 8), they are moved here into the
 * Needs attention inbox, one item each ("Left on a device"), so nothing is lost: a manager can send each one again
 * (it goes through its own route and rules, as if the device had sent it) or discard it.
 *
 * Taken only from an owner or admin signing themselves out ("forced"), or from a device a manager signed out or
 * removed from the Devices list ("requested"). The signed-in login is named as the one who made the changes: the
 * device's outbox belongs to that login. Then the device's sign-out request is cleared (a removed device's row goes).
 */

const Item = z.object({
  clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
  kind: z.string().min(1).max(60),
  dept: z.string().max(40).optional(),
  label: z.string().max(200),
  endpoint: z
    .string()
    .max(300)
    .refine((p) => (p.startsWith("/api/hotel/") || p.startsWith("/api/hms/")) && !/[?#]|\.\./.test(p), "Bad endpoint."),
  method: z.enum(["POST", "PATCH", "PUT", "DELETE"]).default("POST"),
  offlineAt: z.string().datetime().optional(),
  payload: z.record(z.string(), z.unknown()),
});

const Body = z.object({
  slug: z.string().min(1).max(80),
  deviceId: z.string().regex(/^[a-f0-9-]{36}$/).nullable().optional(),
  why: z.enum(["forced", "requested"]),
  items: z.array(Item).max(500),
});

export async function POST(req: Request) {
  try {
    const raw = await req.text();
    if (raw.length > 2_000_000) return NextResponse.json({ error: "Too much to move at once." }, { status: 413 });
    const body = Body.parse(JSON.parse(raw));
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!rateLimit(`hms-signout:${user.id}`, 20, 60_000).ok) return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
    const tenant = await getHotelTenantBySlug(body.slug);
    if (!tenant) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
    const service = createServerSupabaseClient();
    const membership = await readHotelMembership(service, tenant.id, user.id);
    if (!membership) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const request = await pendingSignOut(service, tenant.id, body.deviceId ?? null);
    const allowed = body.why === "requested" ? Boolean(request) : isAdminLikeRole(membership.role);
    if (!allowed) return NextResponse.json({ error: "Only a manager can sign out with changes not sent yet." }, { status: 403 });

    const name = actorDisplayName(user, membership.username);
    const reason = body.why === "requested" ? (request?.removed ? "the device was removed from the Devices list" : "a manager signed the device out") : `${name} signed out before it was sent`;
    let filed = 0;
    for (const item of body.items) {
      const { approvalId: _a, ...payload } = item.payload as Record<string, unknown>;
      const id = await recordAttention(service, {
        tenantId: tenant.id,
        kind: item.kind,
        reason: "left_on_device",
        message: `${item.label}: not sent, because ${reason}. Send it now or discard it.`,
        department: membership.departmentRole,
        clientRef: item.clientRef,
        endpoint: item.endpoint,
        detail: {
          payload,
          offlineAt: item.offlineAt ?? null,
          serverAt: new Date().toISOString(),
          clockSkewMs: typeof payload.clockSkewMs === "number" ? payload.clockSkewMs : 0,
          ...(item.method !== "POST" ? { method: item.method } : {}),
          leftBy: body.why,
        },
        createdBy: user.id,
        createdByName: name,
        deviceId: body.deviceId ?? null,
        offlineAt: item.offlineAt ?? null,
      });
      if (id) filed += 1;
    }
    // Every change must be in the inbox (filed now, or by an earlier try) before the device may forget it.
    if (body.items.length) {
      const refs = body.items.map((i) => i.clientRef);
      const { data, error } = await service.schema("hotel").from("attention_items").select("client_ref").eq("tenant_id", tenant.id).in("client_ref", refs);
      const held = new Set((data ?? []).map((r) => r.client_ref as string));
      if (error || refs.some((r) => !held.has(r))) {
        return NextResponse.json({ error: "Not every change could be moved to Needs attention, so the device stays signed in." }, { status: 500 });
      }
    }

    await recordAudit(service, {
      tenantId: tenant.id,
      action: body.why === "requested" ? "app_device_signed_out" : "offline_signout_forced",
      entityType: "app_device",
      entityId: request?.id ?? null,
      after: { deviceId: body.deviceId ?? null, unsent: body.items.length, filed },
      actor: { userId: user.id, name, department: membership.departmentRole },
    });
    if (request) await finishSignOut(service, tenant.id, request.id, request.removed);
    return NextResponse.json({ ok: true, filed });
  } catch (e) {
    if (e instanceof z.ZodError || e instanceof SyntaxError) return NextResponse.json({ error: "Check the changes and try again." }, { status: 400 });
    console.error("[hms app signout]", e);
    return NextResponse.json({ error: "Could not move the changes." }, { status: 500 });
  }
}
