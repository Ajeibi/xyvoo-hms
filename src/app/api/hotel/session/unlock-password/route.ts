import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getPublicEnv } from "@/lib/env";
import { setActiveState } from "@/lib/hms/active-person";
import { recordAudit } from "@/lib/hms/audit";
import { rateLimitShared } from "@/lib/rate-limit";
import { listSwitchablePeople } from "@/lib/hms/session-switch";

const Schema = z.object({ slug: z.string().min(1), password: z.string().min(1).max(200) });

/**
 * The way back in for a locked screen when the signed-in person has no PIN to enter (never set, or locked).
 * They prove it is them with the password of this login, then set a PIN. Anyone who does have a working PIN
 * must use it, so the password never replaces a PIN on a shared screen.
 */
export async function POST(req: Request) {
  try {
    const body = Schema.parse(await req.json());
    const user = await getSessionUser();
    if (!user?.email) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const tenant = await getHotelTenantBySlug(body.slug);
    if (!tenant) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });

    const limited = await rateLimitShared(`pin-pw-unlock:${tenant.id}:${user.id}`, 8, 10 * 60_000);
    if (!limited.ok) return NextResponse.json({ error: "Too many tries. Wait a few minutes." }, { status: 429 });

    const service = createServerSupabaseClient();
    const people = await listSwitchablePeople(service, tenant.id, user.id);
    const me = people.find((p) => p.userId === user.id);
    if (!me) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (me.hasPin && !me.pinLocked) {
      return NextResponse.json({ error: "You have a PIN. Use it to unlock." }, { status: 400 });
    }

    // Check the password on a throwaway client so it never touches this browser's session.
    const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
    const checker = createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await checker.auth.signInWithPassword({ email: user.email, password: body.password });
    if (error || data.user?.id !== user.id) {
      return NextResponse.json({ error: "That password isn't right." }, { status: 401 });
    }

    await setActiveState(tenant.id, user.id, { userId: user.id, name: me.name });
    await recordAudit(service, {
      tenantId: tenant.id,
      action: "password_unlock",
      entityType: "session",
      entityId: user.id,
      actor: { userId: user.id, name: me.name, department: me.department },
      device: (req.headers.get("user-agent") ?? "").slice(0, 120) || null,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: "Enter your password." }, { status: 400 });
    return NextResponse.json({ error: "Unable to unlock." }, { status: 500 });
  }
}
