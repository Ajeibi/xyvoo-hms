import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { recordAudit } from "@/lib/hms/audit";
import {
  countOutletLogins,
  createOutlet,
  deleteOutletIfUnused,
  loadOutlet,
  loadOutlets,
  outletsAvailable,
  setOutletStatus,
  updateOutlet,
} from "@/lib/hms/outlets";

/*
 * The hotel's points of sale (Settings > Points of sale). Owner and admin only. Creating one makes a new
 * department its logins can be given; pausing stops sales and staff sign-in but keeps every record.
 * Plan: docs/HMS_OUTLETS_PLAN.md (Phase 1).
 */

const Name = z.string().trim().min(2, "Give the point of sale a name.").max(60, "Keep the name under 60 characters.");
const Text = z.string().trim().max(300).optional().nullable();

const CreateSchema = z.object({
  slug: z.string().min(1),
  name: Name,
  template: z.enum(["retail", "service", "fnb"]),
  buyingMode: z.enum(["own", "hotel"]).default("own"),
  booksMode: z.enum(["hotel", "separate"]).default("hotel"),
  receiptHeader: Text,
  receiptFooter: Text,
});

const PatchSchema = z.discriminatedUnion("action", [
  z.object({
    slug: z.string().min(1),
    id: z.string().uuid(),
    action: z.literal("update"),
    name: Name,
    buyingMode: z.enum(["own", "hotel"]),
    booksMode: z.enum(["hotel", "separate"]),
    receiptHeader: Text,
    receiptFooter: Text,
  }),
  z.object({ slug: z.string().min(1), id: z.string().uuid(), action: z.enum(["pause", "resume"]) }),
]);

async function admin(slug: string) {
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return auth;
  if (!isAdminLikeRole(auth.role)) return { error: "Only an owner or admin can manage points of sale." as const, status: 403 as const };
  return auth;
}

const fail = (error: unknown) => {
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
  return NextResponse.json({ error: "Unable to save." }, { status: 500 });
};

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await admin(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const [outlets, available] = await Promise.all([loadOutlets(auth.tenant.id, auth.service), outletsAvailable(auth.service)]);
  const logins = await Promise.all(outlets.map((o) => countOutletLogins(auth.service, auth.tenant.id, o.id)));
  return NextResponse.json({ available, outlets: outlets.map((o, i) => ({ ...o, logins: logins[i] })) });
}

export async function POST(req: Request) {
  try {
    const body = CreateSchema.parse(await req.json());
    const auth = await admin(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const result = await createOutlet(auth.service, auth.tenant.id, auth.user.id, body);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: "outlet_created",
      entityType: "outlet",
      entityId: result.value.id,
      after: { name: result.value.name, template: result.value.template, buying_mode: result.value.buyingMode, books_mode: result.value.booksMode },
    });
    return NextResponse.json({ ok: true, outlet: { ...result.value, logins: 0 } });
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = PatchSchema.parse(await req.json());
    const auth = await admin(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const outlet = await loadOutlet(auth.tenant.id, body.id, auth.service);
    if (!outlet) return NextResponse.json({ error: "Unknown point of sale." }, { status: 404 });

    const result =
      body.action === "update"
        ? await updateOutlet(auth.service, auth.tenant.id, outlet, body)
        : await setOutletStatus(auth.service, auth.tenant.id, auth.user.id, outlet.id, body.action === "pause" ? "paused" : "active");
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });

    await recordAudit(auth.service, {
      tenantId: auth.tenant.id,
      action: body.action === "update" ? "outlet_updated" : body.action === "pause" ? "outlet_paused" : "outlet_resumed",
      entityType: "outlet",
      entityId: outlet.id,
      before: { name: outlet.name, status: outlet.status, buying_mode: outlet.buyingMode, books_mode: outlet.booksMode },
      after: {
        name: result.value.name,
        status: result.value.status,
        buying_mode: result.value.buyingMode,
        books_mode: result.value.booksMode,
        books_mode_from: result.value.booksModeFrom,
      },
    });
    const logins = await countOutletLogins(auth.service, auth.tenant.id, outlet.id);
    return NextResponse.json({ ok: true, outlet: { ...result.value, logins } });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  const id = url.searchParams.get("id");
  if (!slug || !id || !z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "slug and id are required." }, { status: 400 });
  const auth = await admin(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const outlet = await loadOutlet(auth.tenant.id, id, auth.service);
  if (!outlet) return NextResponse.json({ error: "Unknown point of sale." }, { status: 404 });
  const result = await deleteOutletIfUnused(auth.service, auth.tenant.id, id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
  await recordAudit(auth.service, {
    tenantId: auth.tenant.id,
    action: "outlet_deleted",
    entityType: "outlet",
    entityId: id,
    before: { name: outlet.name, template: outlet.template },
  });
  return NextResponse.json({ ok: true });
}
