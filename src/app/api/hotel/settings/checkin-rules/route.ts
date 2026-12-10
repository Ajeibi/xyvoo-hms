import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { CHECKIN_FIELDS, FIELD_MODES, loadCheckInRules, saveCheckInRules } from "@/lib/hms/checkin-rules";

/*
 * Settings > Check-in & payment rules > Check-in form (CP-3). Owner and admin only.
 * Saving writes one audit entry with the rules before and after.
 */

const RulesSchema = z.object({
  slug: z.string().min(1),
  fields: z.record(z.enum(CHECKIN_FIELDS), z.enum(FIELD_MODES)),
  foreignRequired: z.array(z.enum(CHECKIN_FIELDS)).max(CHECKIN_FIELDS.length),
});

const isAdmin = (role: string | null | undefined) => role === "owner" || role === "admin";

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });
  const auth = await requireHotelApiSection(slug, ["settings"]);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isAdmin(auth.role)) return NextResponse.json({ error: "Only the owner or an admin can see these rules." }, { status: 403 });
  const rules = await loadCheckInRules(auth.service, auth.tenant.id);
  return NextResponse.json({ rules }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
  try {
    const body = RulesSchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, ["settings"]);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!isAdmin(auth.role)) return NextResponse.json({ error: "Only the owner or an admin can change these rules." }, { status: 403 });

    const before = await loadCheckInRules(auth.service, auth.tenant.id);
    if (!before.tableReady) {
      return NextResponse.json({ error: "Check-in rules can't be saved yet: the database update for them hasn't been run." }, { status: 503 });
    }
    const saved = await saveCheckInRules(auth.service, auth.tenant.id, { fields: { ...before.fields, ...body.fields }, foreignRequired: body.foreignRequired }, auth.user.id);
    if (!saved.ok) return NextResponse.json({ error: "Could not save the rules. Try again." }, { status: 500 });

    await writeAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "checkin_rules_updated",
      entityType: "tenant",
      entityId: auth.tenant.id,
      before: { fields: before.fields, foreignRequired: before.foreignRequired },
      after: { fields: saved.rules.fields, foreignRequired: saved.rules.foreignRequired },
    });
    return NextResponse.json({ ok: true, rules: saved.rules });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the rules." }, { status: 400 });
    console.error("[checkin-rules PUT]", e);
    return NextResponse.json({ error: "Could not save the rules." }, { status: 500 });
  }
}
