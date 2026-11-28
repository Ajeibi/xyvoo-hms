import { isShopLanguage, SHOP_LANGUAGE_PARAM, STOREFRONT_LANG_HEADER } from "@/lib/store/i18n/languages";
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import {
  AUTH_LOCKED,
  AUTH_PREVIEW_COOKIE,
  AUTH_PREVIEW_PARAM,
  LOCKED_API_PREFIXES,
  LOCKED_PAGE_PREFIXES,
  matchesPrefix,
  previewToken,
  WAITLIST_PATH,
  waitlistProductFor,
} from "@/lib/auth-lock";
import { HOTEL_PREVIEW_COOKIE, HOTEL_PREVIEW_PARAM, HOTEL_SITE_HOST_HEADER, hotelRewritePath } from "@/lib/hms/site/constants";
import { resolveSiteHost } from "@/lib/hms/site/host";
import {
  STOREFRONT_HOST_HEADER,
  STOREFRONT_PATH_HEADER,
  STOREFRONT_PREVIEW_COOKIE,
  STOREFRONT_PREVIEW_PARAM,
  storefrontRewritePath,
} from "@/lib/store/subdomain";

const PROTECTED_PREFIXES = ["/admin", "/tenants", "/onboard", "/hms", "/hms-group", "/storefront"];

const HMS_PWA_PUBLIC_PATH = /^\/hms\/[a-z0-9-]+\/(?:app\/[a-z]+\/(?:manifest\.webmanifest|icon\/[a-z0-9-]+\.png)|install\/[a-z]+)\/?$/i;

/** XYVOO staff sign in on their own page; it must stay reachable without a session. */
const STAFF_LOGIN_PATH = "/admin/login";

function loginPathFor(pathname: string) {
  if (matchesPrefix(pathname, ["/admin"])) return STAFF_LOGIN_PATH;
  return matchesPrefix(pathname, ["/storefront"]) ? "/auth/login/storefront" : "/auth/login";
}

async function applyAuthLock(request: NextRequest): Promise<NextResponse | null> {
  if (!AUTH_LOCKED) return null;

  const { pathname, searchParams } = request.nextUrl;
  const secret = process.env.AUTH_PREVIEW_SECRET;
  const expected = secret ? await previewToken(secret) : null;

  // ?preview=<secret> on any matched page grants the team a bypass cookie.
  const supplied = searchParams.get(AUTH_PREVIEW_PARAM);
  if (supplied !== null) {
    const url = request.nextUrl.clone();
    url.searchParams.delete(AUTH_PREVIEW_PARAM);
    const response = NextResponse.redirect(url);
    if (expected && (await previewToken(supplied)) === expected) {
      response.cookies.set(AUTH_PREVIEW_COOKIE, expected, {
        httpOnly: true,
        secure: request.nextUrl.protocol === "https:",
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
    }
    return response;
  }

  if (expected && request.cookies.get(AUTH_PREVIEW_COOKIE)?.value === expected) return null;

  if (matchesPrefix(pathname, LOCKED_API_PREFIXES)) {
    return NextResponse.json({ error: "Sign-in and registration are not open yet." }, { status: 403 });
  }

  if (matchesPrefix(pathname, LOCKED_PAGE_PREFIXES)) {
    const waitlist = new URL(WAITLIST_PATH, request.url);
    const product = waitlistProductFor(pathname);
    if (product) waitlist.searchParams.set("product", product);
    return NextResponse.redirect(waitlist);
  }

  return null;
}

export async function proxy(request: NextRequest) {
  // Only the proxy may say a request came in on a store subdomain: drop any copy the browser sent.
  const headers = new Headers(request.headers);
  headers.delete(STOREFRONT_HOST_HEADER);
  headers.delete(STOREFRONT_PATH_HEADER);
  headers.delete(STOREFRONT_LANG_HEADER);
  headers.delete(HOTEL_SITE_HOST_HEADER);
  // ?lang=fr on a shop page: show it in that language (the shop checks it offers it).
  const langParam = request.nextUrl.searchParams.get(SHOP_LANGUAGE_PARAM);
  if (isShopLanguage(langParam)) headers.set(STOREFRONT_LANG_HEADER, langParam);

  // <label>.getxyvoo.com is a hotel's website or a store. Both are public, so the
  // pre-launch lock and sign-in checks below don't apply.
  const site = await resolveSiteHost(request.headers.get("host"));

  // <hotel>.getxyvoo.com: serve the hotel's website from /stay/<hotel>. A hotel that
  // isn't published (or never existed) is answered by that route with a plain 404, never by a store.
  if (site?.kind === "hotel") {
    if (site.movedTo) {
      // Swap the first label of the host as it arrived, so the port and root domain (localhost in development) stay.
      const host = (request.headers.get("host") || "").replace(/^[^.:]+/, site.movedTo);
      return NextResponse.redirect(new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, `${request.nextUrl.protocol}//${host}`));
    }
    const target = hotelRewritePath(site.slug, request.nextUrl.pathname);
    if (!target) return NextResponse.next({ request: { headers } });
    headers.set(HOTEL_SITE_HOST_HEADER, site.slug);
    const url = request.nextUrl.clone();
    url.pathname = target;
    return NextResponse.rewrite(url, { request: { headers } });
  }

  // <store>.getxyvoo.com: serve the store's pages from /shop/<store>.
  const storeSlug = site?.slug;
  if (storeSlug) {
    const target = storefrontRewritePath(storeSlug, request.nextUrl.pathname);
    if (!target) return NextResponse.next({ request: { headers } });
    headers.set(STOREFRONT_HOST_HEADER, storeSlug);
    headers.set(STOREFRONT_PATH_HEADER, request.nextUrl.pathname);
    const url = request.nextUrl.clone();
    url.pathname = target;
    return NextResponse.rewrite(url, { request: { headers } });
  }

  // /shop/<store>?sfpreview=1 (or =0): turn the website editor's draft preview on
  // or off for this browser, then drop the parameter. The cookie alone shows
  // nothing: the store only serves its draft to signed-in members.
  const previewParam = request.nextUrl.searchParams.get(STOREFRONT_PREVIEW_PARAM);
  const shopMatch = request.nextUrl.pathname.match(/^\/shop\/([a-z0-9-]+)/i);
  if (previewParam !== null && shopMatch) {
    const url = request.nextUrl.clone();
    url.searchParams.delete(STOREFRONT_PREVIEW_PARAM);
    const response = NextResponse.redirect(url);
    const cookie = { path: `/shop/${shopMatch[1]}`, httpOnly: true, sameSite: "lax" as const, secure: request.nextUrl.protocol === "https:" };
    if (previewParam === "1") response.cookies.set(STOREFRONT_PREVIEW_COOKIE, "1", cookie);
    else response.cookies.set(STOREFRONT_PREVIEW_COOKIE, "", { ...cookie, maxAge: 0 });
    return response;
  }

  // /stay/<hotel>?hspreview=1 (or =0): the same for a hotel's draft website. The hotel only
  // serves its draft to signed-in staff of that hotel.
  const hotelPreviewParam = request.nextUrl.searchParams.get(HOTEL_PREVIEW_PARAM);
  const stayMatch = request.nextUrl.pathname.match(/^\/stay\/([a-z0-9-]+)/i);
  if (hotelPreviewParam !== null && stayMatch) {
    const url = request.nextUrl.clone();
    url.searchParams.delete(HOTEL_PREVIEW_PARAM);
    const response = NextResponse.redirect(url);
    const cookie = { path: `/stay/${stayMatch[1]}`, httpOnly: true, sameSite: "lax" as const, secure: request.nextUrl.protocol === "https:" };
    if (hotelPreviewParam === "1") response.cookies.set(HOTEL_PREVIEW_COOKIE, "1", cookie);
    else response.cookies.set(HOTEL_PREVIEW_COOKIE, "", { ...cookie, maxAge: 0 });
    return response;
  }

  if (shopMatch) headers.set(STOREFRONT_PATH_HEADER, request.nextUrl.pathname.slice(shopMatch[0].length) || "/");

  const locked = await applyAuthLock(request);
  if (locked) return locked;

  if (!matchesPrefix(request.nextUrl.pathname, PROTECTED_PREFIXES) || matchesPrefix(request.nextUrl.pathname, [STAFF_LOGIN_PATH])) {
    return NextResponse.next({ request: { headers } });
  }

  // A department app's manifest and install page are public: browsers fetch the manifest without
  // cookies, and a staff member opens an install link before they have a session. Both check
  // for themselves (the manifest holds nothing private; the install page wants a valid link or an admin).
  if (HMS_PWA_PUBLIC_PATH.test(request.nextUrl.pathname)) {
    return NextResponse.next({ request: { headers } });
  }

  let response = NextResponse.next({
    request: {
      headers,
    },
  });

  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({
          request: {
            headers,
          },
        });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // Verifies the session token (refreshing it first if it is about to expire). With asymmetric
  // JWT signing keys this happens here, without a request to Supabase Auth on every page.
  const { data: claimsData } = await supabase.auth.getClaims();

  if (!claimsData?.claims?.sub) {
    const loginUrl = new URL(loginPathFor(request.nextUrl.pathname), request.url);
    loginUrl.searchParams.set("from", request.nextUrl.pathname);
    // Opened from an installed department app: the sign-in screen is branded with that department.
    const appParam = request.nextUrl.searchParams.get("app");
    if (request.nextUrl.searchParams.get("source") === "pwa" && appParam && /^[a-z]{2,20}$/.test(appParam)) {
      loginUrl.searchParams.set("app", appParam);
    }
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: [
    // Pages matched so ?preview=<secret> works from the homepage too.
    "/((?!_next/static|_next/image|favicon.ico|icon.png|images/|.*\\.(?:png|jpg|jpeg|svg|webp|mp4|ico|txt|xml)$).*)",
    // Each store subdomain serves its own robots.txt and sitemap.xml.
    "/robots.txt",
    "/sitemap.xml",
    // And its product feed for Google and Meta.
    "/feeds/products.xml",
  ],
};
