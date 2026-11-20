import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChargeAdmin } from "@/lib/hms/billing/access";
import { actorDisplayName } from "@/lib/hms/attribution";
import { createInstallLink, listInstallLinks, linkStatus, revokeInstallLink } from "@/lib/hms/pwa/install-links";
import { isHmsAppId } from "@/lib/hms/pwa/apps";

/** Install links for the department apps: owner or admin only. */
function publicLink(row: Awaited<ReturnType<typeof listInstallLinks>>["rows"][number]) {
  return { ...row, status: linkStatus(row) };
}

export async function GET(req: Request) {
  const gate = await requireChargeAdmin(new URL(req.url).searchParams.get("slug") ?? "");
  if ("response" in gate) return gate.response;
  const { rows, missing } = await listInstallLinks(gate.auth.service, gate.auth.tenant.id);
  return NextResponse.json({ links: rows.map(publicLink), missing });
}

const CreateBody = z.object({
  slug: z.string().min(1),
  appId: z.string().refine(isHmsAppId, "Unknown app."),
  days: z.coerce.number().int().min(1).max(30).optional(),
  label: z.string().max(80).optional(),
});

export async function POST(req: Request) {
  try {
    const body = CreateBody.parse(await req.json());
    const gate = await requireChargeAdmin(body.slug);
    if ("response" in gate) return gate.response;
    const { auth } = gate;
    const result = await createInstallLink(auth.service, {
      tenantId: auth.tenant.id,
      appId: body.appId,
      days: body.days,
      label: body.label,
      userId: auth.user.id,
      userName: actorDisplayName(auth.user, null),
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    const origin = new URL(req.url).origin;
    const url = `${origin}/hms/${body.slug}/install/${body.appId}?t=${result.token}`;
    return NextResponse.json({ ok: true, url, link: publicLink(result.link) });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[apps links POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

const RevokeBody = z.object({ slug: z.string().min(1), id: z.string().uuid() });

/** Revoke a link: it stops working at once. */
export async function DELETE(req: Request) {
  try {
    const body = RevokeBody.parse(await req.json());
    const gate = await requireChargeAdmin(body.slug);
    if ("response" in gate) return gate.response;
    const { auth } = gate;
    const result = await revokeInstallLink(auth.service, auth.tenant.id, body.id, auth.user.id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: "Check the link and try again." }, { status: 400 });
    console.error("[apps links DELETE]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
