import { NextResponse } from "next/server";
import { createSupabaseAuthServerClient } from "@/lib/supabase/auth-server";
import { getUserHotelDashboardPath } from "@/lib/auth/redirects";
import { getPlatformStaff } from "@/lib/platform/staff";

/** Where a hotel login goes after signing in at /auth/login. */
export async function POST() {
  const supabase = await createSupabaseAuthServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // XYVOO staff have their own sign-in. Staff and hotel logins are kept apart, so a staff
  // account is signed out here and sent to the staff page instead of being let in.
  if (await getPlatformStaff(user.id)) {
    await supabase.auth.signOut();
    return NextResponse.json({ redirectTo: "/admin/login?notice=use-staff-sign-in" });
  }

  const hotelDashboardPath = await getUserHotelDashboardPath(user.id);
  return NextResponse.json({ redirectTo: hotelDashboardPath || "/register" });
}
