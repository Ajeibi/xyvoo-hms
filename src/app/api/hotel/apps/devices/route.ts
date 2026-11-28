import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChargeAdmin } from "@/lib/hms/billing/access";
import { recordAudit } from "@/lib/hms/audit";
import { listDevices, removeDevice } from "@/lib/hms/pwa/devices";

/** The Devices list for the department apps: owner or admin only. */
export async function GET(req: Request) {
  const gate = await requireChargeAdmin(new URL(req.url).searchParams.get("slug") ?? "");
  if ("response" in gate) return gate.response;
  const { rows, missing } = await listDevices(gate.auth.service, gate.auth.tenant.id);
  return NextResponse.json({ devices: rows, missing });
}

const RemoveBody = z.object({ slug: z.string().min(1), id: z.string().uuid() });

/**
 * Takes a device off the list. It does not sign the device out: a device that is still in use puts
 * itself back on the list the next time its app opens. To lock a person out, suspend their login.
 */
export async function DELETE(req: Request) {
  try {
    const body = RemoveBody.parse(await req.json());
    const gate = await requireChargeAdmin(body.slug);
    if ("response" in gate) return gate.response;
    const ok = await removeDevice(gate.auth.service, gate.auth.tenant.id, body.id);
    if (!ok) return NextResponse.json({ error: "Could not remove the device." }, { status: 400 });
    await recordAudit(gate.auth.service, { tenantId: gate.auth.tenant.id, action: "app_device_removed", entityType: "app_device", entityId: body.id });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: "Check the device and try again." }, { status: 400 });
    console.error("[apps devices DELETE]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
