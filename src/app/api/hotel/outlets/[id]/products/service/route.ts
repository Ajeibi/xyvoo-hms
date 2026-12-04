import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { requireOutletManager } from "@/lib/hms/outlet-access";
import { ServiceSetupSchema } from "@/lib/hms/outlet-service-rules";
import { saveServiceSetup } from "@/lib/hms/outlet-services";

/*
 * A service's set-up: the time it sells and the stock it uses up each time (outlets plan, Phase 8). The HOD or
 * an owner/admin sets it; the whole set-up is replaced each time.
 */

type Ctx = { params: Promise<{ id: string }> };

const BodySchema = ServiceSetupSchema.extend({ slug: z.string().min(1), productId: z.string().uuid() });

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const result = await saveServiceSetup(auth.service, auth.tenant.id, auth.outlet.id, body.productId, { minutes: body.minutes, uses: body.uses });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "outlet_service_setup_changed",
      entityType: "outlet_product",
      entityId: body.productId,
      before: { minutes: result.value.before.minutes, uses: result.value.before.uses },
      after: { outlet: auth.outlet.name, name: result.value.name, minutes: result.value.after.minutes, uses: result.value.after.uses },
    });
    return NextResponse.json({ ok: true, setup: result.value.after });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet service setup]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
