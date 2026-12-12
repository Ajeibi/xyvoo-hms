import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChargeAdmin } from "@/lib/hms/billing/access";
import { recordAudit } from "@/lib/hms/audit";
import { listDevices, removeDevice, requestDeviceSignOut } from "@/lib/hms/pwa/devices";

/** The Devices list for the department apps: owner or admin only. */
export async function GET(req: Request) {
  const gate = await requireChargeAdmin(new URL(req.url).searchParams.get("slug") ?? "");
  if ("response" in gate) return gate.response;
  const { rows, missing } = await listDevices(gate.auth.service, gate.auth.tenant.id);
  return NextResponse.json({ devices: rows, missing });
}

const RemoveBody = z.object({ slug: z.string().min(1), id: z.string().uuid() });

/**
 * Takes a device off the list, and signs it out (OF-11): on its next contact it moves any changes it hasn't sent to
 * Needs attention, signs out, and its row goes. It comes back only if someone signs in on it again. To lock a person
 * out everywhere, suspend their login.
 */
export async function DELETE(req: Request) {
  try {
    const body = RemoveBody.parse(await req.json());
    const gate = await requireChargeAdmin(body.slug);
    if ("response" in gate) return gate.response;
    const result = await removeDevice(gate.auth.service, gate.auth.tenant.id, body.id, gate.auth.user.id);
    if (!result.ok) return NextResponse.json({ error: "Could not remove the device." }, { status: 400 });
    await recordAudit(gate.auth.service, { tenantId: gate.auth.tenant.id, action: "app_device_removed", entityType: "app_device", entityId: body.id, after: { signsOut: result.signsOut } });
    return NextResponse.json({ ok: true, signsOut: result.signsOut });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: "Check the device and try again." }, { status: 400 });
    console.error("[apps devices DELETE]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

/**
 * Signs a device out without taking it off the list (OF-11). It hears it on its next contact: changes it hasn't sent go
 * to Needs attention first, so nothing is lost.
 */
export async function PATCH(req: Request) {
  try {
    const body = RemoveBody.extend({ action: z.literal("signout") }).parse(await req.json());
    const gate = await requireChargeAdmin(body.slug);
    if ("response" in gate) return gate.response;
    const ok = await requestDeviceSignOut(gate.auth.service, gate.auth.tenant.id, body.id, gate.auth.user.id);
    if (!ok) return NextResponse.json({ error: "This device can't be signed out from here. It may be from an older version of the app, or a database update is still to be run." }, { status: 400 });
    await recordAudit(gate.auth.service, { tenantId: gate.auth.tenant.id, action: "app_device_signout_requested", entityType: "app_device", entityId: body.id });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: "Check the device and try again." }, { status: 400 });
    console.error("[apps devices PATCH]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
