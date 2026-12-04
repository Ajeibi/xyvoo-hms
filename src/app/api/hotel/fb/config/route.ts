import { NextResponse } from "next/server";
import { z } from "zod";
import { loadFbConfig } from "@/lib/hms/fb-menu";
import { limitFbConfig } from "@/lib/hms/fb-outlet-scope";
import { fbForbidden, requireFbApi } from "../_lib";

const QuerySchema = z.object({
  slug: z.string().min(1),
  seed: z.enum(["0", "1"]).optional(),
});

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = QuerySchema.parse({
      slug: url.searchParams.get("slug"),
      seed: url.searchParams.get("seed") ?? undefined,
    });
    const auth = await requireFbApi(query.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const denied = fbForbidden(auth.capabilities, "canUsePos");
    if (denied && !auth.capabilities.canConfigure && !auth.capabilities.canViewKitchenBoard) {
      return NextResponse.json({ error: denied.error }, { status: denied.status });
    }

    const config = await loadFbConfig(auth.service, auth.tenant.id, {
      // A point-of-sale login never seeds the hotel's default menu.
      seedDefaults: query.seed !== "0" && !auth.outletScope,
    });
    const visible = auth.outletScope ? limitFbConfig(config, auth.outletScope.ids) : config;
    return NextResponse.json({ ...visible, capabilities: auth.capabilities });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
