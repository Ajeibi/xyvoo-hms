import { getHmsApp } from "@/lib/hms/pwa/apps";

/*
 * The old data-free offline shell lived here (/hms/<hotel>/offline/<department>). It is gone: offline, the
 * service worker now shows the real saved pages. Old installs, alert links and bookmarks that still point here
 * are sent to the department's home (or the hotel's home for an unknown department), never a 404.
 * The service worker does the same redirect itself (public/hms-alerts-sw.js), so this also works offline.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string; dept: string }> }) {
  const { slug, dept } = await params;
  const safeSlug = /^[a-z0-9-]{1,80}$/i.test(slug) ? slug : null;
  if (!safeSlug) return Response.redirect(new URL("/hms", req.url), 307);
  const app = getHmsApp(dept);
  return Response.redirect(new URL(app ? app.homePath(safeSlug) : `/hms/${safeSlug}`, req.url), 307);
}
