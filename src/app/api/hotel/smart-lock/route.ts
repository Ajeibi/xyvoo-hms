import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getRoomsCapabilities } from "@/lib/hms/rooms-rbac";
import { recordSettingChange } from "@/lib/hms/settings-audit";

const BodySchema = z.object({
  slug: z.string().min(1),
  provider: z.enum(["audit_only", "mock", "http_webhook"]),
  apiBaseUrl: z.string().url().optional().or(z.literal("")),
  apiKey: z.string().max(200).optional(),
});

type LockSetup = { provider?: string; apiBaseUrl?: string; apiKey?: string };

/** What a screen may know about the lock setup. The provider's key never leaves the server, only whether one is saved. */
function publicSetup(setup: LockSetup) {
  return { provider: setup.provider, apiBaseUrl: setup.apiBaseUrl, hasApiKey: Boolean(setup.apiKey) };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });

  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const setup = ((auth.tenant as { smart_lock_setup?: unknown }).smart_lock_setup ?? {}) as LockSetup;
  return NextResponse.json({ setup: publicSetup(setup) });
}

export async function PATCH(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getRoomsCapabilities(auth.role);
    if (!caps.canRemoteUnlock) {
      return NextResponse.json({ error: "Manager access required." }, { status: 403 });
    }

    const setup = {
      provider: body.provider,
      apiBaseUrl: body.apiBaseUrl || undefined,
      ...(body.apiKey ? { apiKey: body.apiKey } : {}),
    };

    const { error } = await auth.service
      .from("tenants")
      .update({ smart_lock_setup: setup })
      .eq("id", auth.tenant.id);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    // The key itself never goes in the log.
    const old = ((auth.tenant as { smart_lock_setup?: unknown }).smart_lock_setup ?? {}) as LockSetup;
    await recordSettingChange(auth.service, {
      tenantId: auth.tenant.id,
      action: "smart_lock_changed",
      entityType: "hotel_settings",
      before: { Provider: old.provider, Address: old.apiBaseUrl, Key: old.apiKey ? "set" : "none" },
      after: { Provider: setup.provider, Address: setup.apiBaseUrl, Key: !body.apiKey ? "none" : body.apiKey === old.apiKey ? "set" : "changed" },
    });
    return NextResponse.json({ ok: true, setup: publicSetup(setup) });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to save." }, { status: 500 });
  }
}
