import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createSupabaseAuthServerClient } from "@/lib/supabase/auth-server";

const ALLOWED_REDIRECTS = new Set(["/auth/login", "/auth/login/storefront", "/admin/login"]);

export async function POST(request: Request) {
  const supabase = await createSupabaseAuthServerClient();
  await supabase.auth.signOut();

  // Forget whoever had the keys on this screen.
  const jar = await cookies();
  for (const cookie of jar.getAll()) {
    if (cookie.name.startsWith("hms_active_")) jar.delete(cookie.name);
  }

  const requested = new URL(request.url).searchParams.get("redirect") || "";
  const destination = ALLOWED_REDIRECTS.has(requested) ? requested : "/auth/login";
  const url = new URL(destination, request.url);
  // 303 makes the browser follow with GET. The default 307 replays the POST on
  // the login page, which only serves GET and answers 405 in production.
  return NextResponse.redirect(url, 303);
}
