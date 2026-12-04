import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { loadCover, saveCoverWindow } from "@/lib/hms/outlet-cover";
import { COVER_WINDOWS } from "@/lib/hms/outlet-cover-rules";

/*
 * Days of cover, reorder points and suggested orders of a point of sale (anyone who holds it reads them); the
 * window the averages use (its HOD or an owner/admin). Plan: docs/HMS_OUTLETS_PLAN.md (4.5, Phase 7).
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.outlet.template === "fnb") return NextResponse.json({ error: "A Bar / food outlet keeps its stock in the restaurant and bar system." }, { status: 400 });
  return NextResponse.json({ cover: await loadCover(auth.service, auth.tenant.id, auth.outlet) });
}

const Schema = z.object({
  slug: z.string().min(1),
  window: z.coerce.number().refine((v) => (COVER_WINDOWS as readonly number[]).includes(v), "Pick 7, 14 or 28 days."),
});

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const saved = await saveCoverWindow(auth.service, auth.tenant.id, auth.outlet.id, body.window as 7 | 14 | 28);
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 409 });
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "outlet_cover_window_changed",
      entityType: "outlet",
      entityId: auth.outlet.id,
      after: { outlet: auth.outlet.name, days: body.window },
    });
    return NextResponse.json({ ok: true, cover: await loadCover(auth.service, auth.tenant.id, auth.outlet) });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet cover]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
