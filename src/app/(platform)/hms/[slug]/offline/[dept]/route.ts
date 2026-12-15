import { getHmsApp } from "@/lib/hms/pwa/apps";

/*
 * The old data-free offline shell lived here (/hms/<hotel>/offline/<department>). It is gone: offline, the
 * service worker now shows the real saved pages. Old installs, alert links and bookmarks that still point here
 * are sent to the department's home (the named section, or the dashboard for anything unknown), never a 404.
 * The service worker does the same redirect itself (public/hms-alerts-sw.js), so this also works offline.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string; dept: string }> }) {
  const { slug, dept } = await params;
  const safeSlug = /^[a-z0-9-]{1,80}$/i.test(slug) ? slug : null;
  if (!safeSlug) return Response.redirect(new URL("/hms", req.url), 307);
  const app = getHmsApp(dept);
  if (app) return Response.redirect(new URL(app.homePath(safeSlug), req.url), 307);
  // An old link that named a section (/offline/frontdesk) goes there; anything else to the dashboard, since
  // /hms/<hotel> itself has no page.
  const section = dept.toLowerCase();
  const target = SECTIONS.has(section) ? section : "dashboard";
  return Response.redirect(new URL(`/hms/${safeSlug}/${target}`, req.url), 307);
}

/** Keep in step with SECTIONS in public/hms-alerts-sw.js. */
const SECTIONS = new Set(["frontdesk", "housekeeping", "restaurant-bar", "kitchen", "maintenance", "inventory", "procurement", "accounts", "cashier", "hr", "outlets", "reservations", "rooms", "guests", "reports", "dashboard"]);
