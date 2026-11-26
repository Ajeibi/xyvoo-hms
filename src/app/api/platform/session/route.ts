import { NextResponse } from "next/server";
import { createSupabaseAuthServerClient } from "@/lib/supabase/auth-server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getPlatformStaff, requestIp, writePlatformAudit } from "@/lib/platform/staff";

/**
 * POST /api/platform/session — called by /admin/login right after the password sign-in.
 * Lets active XYVOO staff through; any other login is signed out again, so a hotel or store
 * account never holds a session that came from the staff page.
 */
export async function POST(req: Request) {
  const supabase = await createSupabaseAuthServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Your session has ended. Please sign in again." }, { status: 401 });

  const staff = await getPlatformStaff(user.id);
  if (!staff) {
    await supabase.auth.signOut();
    return NextResponse.json(
      { error: "This is not an active XYVOO staff account. Hotel and store owners sign in on the hotel or store sign-in page." },
      { status: 403 },
    );
  }

  const now = new Date().toISOString();
  await createServerSupabaseClient().from("platform_staff").update({ last_sign_in_at: now, updated_at: now }).eq("user_id", staff.userId);
  await writePlatformAudit({ actor: staff, action: "staff_signed_in", ip: requestIp(req) });

  return NextResponse.json({ redirectTo: "/admin" });
}
