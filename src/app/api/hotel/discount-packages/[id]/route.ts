import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import { recordSettingChange } from "@/lib/hms/settings-audit";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = z.object({ slug: z.string().min(1), isActive: z.boolean() }).parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdminLikeRole(auth.role)) return NextResponse.json({ error: "Only an owner or admin can manage discount codes." }, { status: 403 });
    const { data: old } = await auth.service.schema("hotel").from("discount_packages").select("code,percent,is_active").eq("tenant_id", auth.tenant.id).eq("id", id).maybeSingle();
    if (!old) return NextResponse.json({ error: "That discount code wasn't found." }, { status: 404 });
    const { error } = await auth.service.schema("hotel").from("discount_packages").update({ is_active: body.isActive }).eq("tenant_id", auth.tenant.id).eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    if (Boolean(old.is_active) !== body.isActive) {
      await recordSettingChange(auth.service, {
        tenantId: auth.tenant.id,
        action: body.isActive ? "discount_code_switched_on" : "discount_code_switched_off",
        entityType: "discount_code",
        entityId: id,
        name: `${old.code} (${Number(old.percent)}% off)`,
      });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

/** Stays that used the code keep the percent they got; the code is only a shortcut for filling it in. */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const slug = z.string().min(1).parse(new URL(req.url).searchParams.get("slug"));
    const auth = await requireHotelApiMember(slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdminLikeRole(auth.role)) return NextResponse.json({ error: "Only an owner or admin can manage discount codes." }, { status: 403 });
    const { data: old } = await auth.service.schema("hotel").from("discount_packages").select("code,percent").eq("tenant_id", auth.tenant.id).eq("id", id).maybeSingle();
    if (!old) return NextResponse.json({ error: "That discount code wasn't found." }, { status: 404 });
    const { error } = await auth.service.schema("hotel").from("discount_packages").delete().eq("tenant_id", auth.tenant.id).eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await recordSettingChange(auth.service, {
      tenantId: auth.tenant.id,
      action: "discount_code_deleted",
      entityType: "discount_code",
      entityId: id,
      name: `${old.code} (${Number(old.percent)}% off)`,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
