import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { postingDate } from "@/lib/hms/business-date";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { bookOutletEvents, loadBooksOverview, recordHotelPaidFor, recordLedgerEntry, recordSettlement } from "@/lib/hms/outlet-accounting";
import { BooksActionSchema } from "@/lib/hms/outlet-accounting-rules";
import { requireOutletApi, requireOutletManager } from "@/lib/hms/outlet-access";

/*
 * A point of sale's books (outlets plan, Phase 5): the hotel balance and its settlements, the separate-books ledger,
 * and any booking that failed. Only the outlet's HOD or an owner/admin sees or changes them. Payments are recorded,
 * never taken.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireOutletApi(slug, id);
  if ("error" in auth && auth.error) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!hasFullHotelAccess(auth.role, auth.departmentRole) && auth.staffLevel !== "hod") {
    return NextResponse.json({ error: "Only the head of this point of sale can see its books." }, { status: 403 });
  }
  await bookOutletEvents(auth.service, auth.tenant.id, auth.outlet.id, { userId: auth.actor.userId, name: auth.actor.name });
  const overview = await loadBooksOverview(auth.service, auth.tenant.id, auth.outlet, await postingDate(auth.service, auth.tenant.id));
  if (!overview) return NextResponse.json({ error: "Accounting for points of sale isn't switched on yet. The database update hasn't been run." }, { status: 409 });
  return NextResponse.json({ overview });
}

const Schema = z.intersection(z.object({ slug: z.string().min(1) }), BooksActionSchema);

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Schema.parse(await req.json());
    const auth = await requireOutletManager(body.slug, id);
    if ("error" in auth && auth.error) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const actor = { userId: auth.actor.userId, name: auth.actor.name };
    const side = hasFullHotelAccess(auth.role, auth.departmentRole) ? ("hotel" as const) : ("outlet" as const);
    const audit = (action: string, after: Record<string, unknown>) => recordAudit(service, { tenantId: tenant.id, action, entityType: "outlet", entityId: outlet.id, after: { outlet: outlet.name, ...after } });

    if (body.action === "retry") {
      const r = await bookOutletEvents(service, tenant.id, outlet.id, actor);
      return NextResponse.json({ ok: true, ...r });
    }
    const result =
      body.action === "settle"
        ? await recordSettlement(service, tenant.id, outlet, actor, { direction: body.direction, amount: body.amount, method: body.method, note: body.note, side })
        : body.action === "hotel_paid_for"
          ? await recordHotelPaidFor(service, tenant.id, outlet, actor, { amount: body.amount, what: body.what, note: body.note, side })
          : await recordLedgerEntry(service, tenant.id, outlet, actor, { kind: body.kind, amount: body.amount, method: body.method, memo: body.memo });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await audit(`outlet_books_${body.action}`, { amount: body.amount, ...("direction" in body ? { direction: body.direction } : {}), ...("kind" in body ? { kind: body.kind } : {}) });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet books]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
