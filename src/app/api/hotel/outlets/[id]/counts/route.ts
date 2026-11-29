import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";
import { approveCount, cancelCount, listCounts, reopenCount, saveCountLines, startCount, submitCount } from "@/lib/hms/outlet-stock";
import { CountLinesSchema } from "@/lib/hms/outlet-stock-rules";

/*
 * Stock counts. Anyone who holds the outlet starts one, enters what is on the shelf and submits it; its HOD (or an
 * owner/admin) approves it, which corrects the stock by the differences, sends it back, or cancels it.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ counts: await listCounts(auth.service, auth.tenant.id, auth.outlet.id) });
}

const Slug = { slug: z.string().min(1) };
const Schema = z.discriminatedUnion("action", [
  z.object({ ...Slug, action: z.literal("start"), categoryId: z.string().uuid().nullable().default(null), scope: z.string().trim().max(80).default("All stock") }),
  CountLinesSchema.extend({ ...Slug, action: z.literal("save"), countId: z.string().uuid() }),
  CountLinesSchema.extend({ ...Slug, action: z.literal("submit"), countId: z.string().uuid() }),
  z.object({ ...Slug, action: z.enum(["approve", "reopen", "cancel"]), countId: z.string().uuid() }),
]);

const MANAGER_ACTIONS = new Set(["approve", "reopen", "cancel"]);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = MANAGER_ACTIONS.has(body.action) ? await requireOutletManager(body.slug, id) : await requireOutletApi(body.slug, id, { write: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const actor = { userId: auth.actor.userId, name: auth.actor.name };

    let countId: string;
    let audit: Record<string, unknown> = { outlet: outlet.name };
    if (body.action === "start") {
      const r = await startCount(service, tenant.id, outlet.id, actor, body.categoryId, body.scope);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      countId = r.value.id;
      audit = { ...audit, scope: body.scope, lines: r.value.lines.length };
    } else {
      countId = body.countId;
      if (body.action === "save" || body.action === "submit") {
        const saved = await saveCountLines(service, tenant.id, outlet.id, countId, body.lines);
        if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status ?? 400 });
      }
      const r =
        body.action === "save"
          ? { ok: true as const, value: null }
          : body.action === "submit"
            ? await submitCount(service, tenant.id, outlet.id, countId, actor)
            : body.action === "approve"
              ? await approveCount(service, tenant.id, outlet.id, countId, actor)
              : body.action === "reopen"
                ? await reopenCount(service, tenant.id, outlet.id, countId)
                : await cancelCount(service, tenant.id, outlet.id, countId);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
      if (body.action === "approve" && r.value) audit = { ...audit, variance_value: (r.value as { varianceValue: number }).varianceValue };
    }

    if (body.action !== "save") {
      await recordAudit(service, {
        tenantId: tenant.id,
        action: `outlet_count_${{ start: "started", submit: "submitted", approve: "approved", reopen: "sent_back", cancel: "cancelled" }[body.action]}`,
        entityType: "outlet_count",
        entityId: countId,
        after: audit,
      });
    }
    const count = (await listCounts(service, tenant.id, outlet.id, 20)).find((c) => c.id === countId) ?? null;
    return NextResponse.json({ ok: true, count });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet counts]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
