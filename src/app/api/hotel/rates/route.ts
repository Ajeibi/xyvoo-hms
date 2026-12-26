import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { ensureDefaultPlan, loadRateBook } from "@/lib/hms/rates/book";
import {
  PlanInput,
  PriceInput,
  RestrictionInput,
  deletePlan,
  deletePriceRule,
  deleteRestriction,
  makeDefaultPlan,
  savePlan,
  savePriceRule,
  saveRestriction,
} from "@/lib/hms/rates/admin";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { changedSince, changedSinceRefusal, pickFields } from "@/lib/hms/offline-clash";

/**
 * GET /api/hotel/rates?slug= — the hotel's rate book: plans, price rules, restrictions.
 * POST — change it. One body, an `action` says what: plan, delete_plan, default_plan, price,
 * delete_price, restriction, delete_restriction. Changes are for owners and admins.
 */

const READERS = ["revenue", "reservations", "frontdesk"] as const;

async function payload(auth: Exclude<Awaited<ReturnType<typeof requireHotelApiSection>>, { error: string }>) {
  const book = await loadRateBook(auth.service, auth.tenant);
  const { data: companies } = await auth.service
    .schema("hotel")
    .from("ar_customers")
    .select("id,name")
    .eq("tenant_id", auth.tenant.id)
    .eq("status", "active")
    .order("name")
    .limit(500);
  return { book, companies: (companies ?? []).map((c) => ({ id: String(c.id), name: String(c.name) })), canManage: isAdminLikeRole(auth.role) };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = await requireHotelApiSection(url.searchParams.get("slug") ?? "", [...READERS]);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (isAdminLikeRole(auth.role)) {
    try {
      await ensureDefaultPlan(auth.service, auth.tenant.id, auth.user.id);
    } catch {
      /* the screen explains what's missing */
    }
  }
  return NextResponse.json(await payload(auth));
}

const Body = z.discriminatedUnion("action", [
  // A plan change may wait on a device (OF-9); the other changes need a connection.
  offlineMetaSchema.extend({ action: z.literal("plan"), slug: z.string().min(1), plan: PlanInput }),
  z.object({ action: z.literal("delete_plan"), slug: z.string().min(1), id: z.string().uuid() }),
  z.object({ action: z.literal("default_plan"), slug: z.string().min(1), id: z.string().uuid() }),
  z.object({ action: z.literal("price"), slug: z.string().min(1), price: PriceInput }),
  z.object({ action: z.literal("delete_price"), slug: z.string().min(1), id: z.string().uuid() }),
  z.object({ action: z.literal("restriction"), slug: z.string().min(1), restriction: RestrictionInput }),
  z.object({ action: z.literal("delete_restriction"), slug: z.string().min(1), id: z.string().uuid() }),
]);

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, [...READERS]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdminLikeRole(auth.role)) return NextResponse.json({ error: "Only an owner or admin can change rates." }, { status: 403 });

    const ctx = { tenantId: auth.tenant.id, userId: auth.user.id };
    const book = await loadRateBook(auth.service, auth.tenant);
    const withTypes = { ...ctx, roomTypeIds: book.roomTypes.map((t) => t.id), book };

    if (body.action === "plan") {
      // Changed by someone else since the device saw the plan: both versions go to Needs attention to pick one.
      const out = await runOfflineAction({
        service: auth.service,
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        kind: "settings-rate-plan",
        endpoint: "/api/hotel/rates",
        meta: body,
        handler: async (c) => {
          const now = body.plan.id ? book.plans.find((p) => p.id === body.plan.id) : undefined;
          if (now && changedSince(c.baseVersion, now.updatedAt)) {
            const current = pickFields(now as unknown as Record<string, unknown>, Object.keys(body.plan));
            return changedSinceRefusal(`The rate plan "${now.name}"`, current, { type: "rate_plan", ref: now.id });
          }
          const r = await savePlan(auth.service, withTypes, body.plan);
          if (!r.ok) return { refused: r.error ?? "Not saved.", status: 400 };
          return { ok: true, entityType: "rate_plan", entityId: body.plan.id ?? c.entityId, result: await payload(auth) };
        },
      });
      return NextResponse.json(out.body, { status: out.status });
    }

    let result: { ok: boolean; error?: string };
    switch (body.action) {
      case "delete_plan":
        result = await deletePlan(auth.service, ctx, body.id);
        break;
      case "default_plan":
        result = await makeDefaultPlan(auth.service, ctx, body.id);
        break;
      case "price":
        result = await savePriceRule(auth.service, withTypes, body.price);
        break;
      case "delete_price":
        result = await deletePriceRule(auth.service, ctx, body.id);
        break;
      case "restriction":
        result = await saveRestriction(auth.service, withTypes, body.restriction);
        break;
      case "delete_restriction":
        result = await deleteRestriction(auth.service, ctx, body.id);
        break;
    }
    if (!result.ok) return NextResponse.json({ error: result.error ?? "Not saved." }, { status: 400 });
    return NextResponse.json({ ok: true, ...(await payload(auth)) });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the details." }, { status: 400 });
    console.error("[api/hotel/rates]", e);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
