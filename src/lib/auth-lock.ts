/**
 * Pre-launch lock for sign-in and registration.
 *
 * Locked unless NEXT_PUBLIC_AUTH_LOCKED is explicitly "false", so a fresh
 * deployment is never accidentally open. The team bypasses it by visiting
 * any page with ?preview=<AUTH_PREVIEW_SECRET>, which sets a cookie.
 */
export const AUTH_LOCKED = process.env.NEXT_PUBLIC_AUTH_LOCKED !== "false";

export const AUTH_PREVIEW_COOKIE = "xyvoo_preview";
export const AUTH_PREVIEW_PARAM = "preview";
/** Where locked pages send people: the alpha-test message and waitlist sign-up. */
export const WAITLIST_PATH = "/waitlist";

/** The product a locked page belongs to, so the waitlist can say which one they were after. */
export function waitlistProductFor(pathname: string): "hms" | "storefront" | null {
  if (matchesPrefix(pathname, ["/auth/login/storefront", "/register/storefront", "/storefront", "/join"])) return "storefront";
  return null;
}

/**
 * Only the storefront is locked: the HMS is open, so its sign-in, registration
 * and dashboards are not listed here.
 */
// /join creates accounts for invited storefront team members, so it is locked with sign-up.
export const LOCKED_PAGE_PREFIXES = ["/auth/login/storefront", "/register/storefront", "/join", "/storefront"];

/** API routes that return 403 while locked. */
export const LOCKED_API_PREFIXES = ["/api/store/auth", "/api/store/register", "/api/store/team/join"];

/**
 * Hotel self-registration is closed for good, whatever the lock flag or preview cookie says:
 * XYVOO staff create hotels from /onboard. These routes only ever served the public sign-up form.
 */
export const CLOSED_HOTEL_REGISTRATION_API_PREFIXES = ["/api/hotel/register"];

export function matchesPrefix(pathname: string, prefixes: string[]) {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** The cookie stores a hash of the secret, never the secret itself. */
export async function previewToken(secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`xyvoo-preview:${secret}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
