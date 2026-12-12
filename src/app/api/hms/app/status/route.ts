import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { resolveEffectiveUser } from "@/lib/hms/active-person";
import { readHotelMembership } from "@/lib/hms/membership-role";
import { actorDisplayName } from "@/lib/hms/attribution";
import { pendingSignOut, recordDevice, trackStuckDevice } from "@/lib/hms/pwa/devices";
import { HMS_APP_MIN_VERSION_DEFAULT, HMS_APP_VERSION } from "@/lib/hms/pwa/offline/constants";
import { parsePending, parseReport } from "@/lib/hms/pwa/offline/warm-up";

/*
 * The app's small check-in with the server, made whenever it is online:
 *   minVersion  the oldest app build the server still accepts (raise HMS_APP_MIN_VERSION on a breaking release)
 *   serverTime  the server's clock, so the device can tell its own is wrong
 *   device      (installed apps only) the app also reports a random device id, its app and a short label, which feeds the
 *               Devices list on the Apps page. With it, how much of the hotel the device keeps offline (saved
 *               screens, their size and age) and its storage (used, allowed, kept by the browser or not).
 *               Any device holding changes not synced yet reports how many and the oldest one's time, browser tab
 *               or app, so the night audit can see it (OF-10).
 *               Nothing else about the device is kept.
 *   session     "ok", "suspended" (the app empties the device's saved data), "none" (signed out / not a member), or
 *               "signout": a manager signed this device out or removed it from the Devices list (OF-11). The app moves its
 *               unsent changes to Needs attention, then signs out. Every status call names the device (dv) for this.
 * Never cached, and says nothing about the hotel beyond that.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const slug = params.get("slug") ?? "";
  const configured = Number(process.env.HMS_APP_MIN_VERSION);
  const minVersion = Number.isFinite(configured) && configured > 0 ? configured : HMS_APP_MIN_VERSION_DEFAULT;
  const base = { minVersion, currentVersion: HMS_APP_VERSION, serverTime: Date.now() };
  const headers = { "Cache-Control": "no-store" };

  const user = await getSessionUser();
  const tenant = user && /^[a-z0-9-]{1,80}$/i.test(slug) ? await getHotelTenantBySlug(slug) : null;
  if (!user || !tenant) return NextResponse.json({ ...base, session: "none" }, { headers });

  const service = createServerSupabaseClient();
  const effective = await resolveEffectiveUser(tenant.id, user.id);
  const [own, acting] = await Promise.all([
    readHotelMembership(service, tenant.id, user.id),
    effective.userId === user.id ? null : readHotelMembership(service, tenant.id, effective.userId),
  ]);
  const members = effective.userId === user.id ? [own] : [own, acting];
  if (members.some((m) => !m)) return NextResponse.json({ ...base, session: "none" }, { headers });
  if (members.some((m) => m && m.status === "suspended")) return NextResponse.json({ ...base, session: "suspended" }, { headers });
  const deviceId = params.get("d");
  const appId = params.get("app");
  const signout = await pendingSignOut(service, tenant.id, deviceId ?? params.get("dv"));
  if (signout) return NextResponse.json({ ...base, session: "signout", signoutReason: signout.removed ? "removed" : "manager" }, { headers });
  if (deviceId && appId) {
    const pending = parsePending(params);
    await recordDevice(service, { tenantId: tenant.id, appId, deviceId, platform: params.get("p") ?? "other", label: params.get("l"), userId: user.id, userName: actorDisplayName(user, own?.username), seen: true, offline: parseReport(params), pending });
    if (pending) await trackStuckDevice(service, tenant.id, deviceId);
  }
  return NextResponse.json({ ...base, session: "ok" }, { headers });
}
