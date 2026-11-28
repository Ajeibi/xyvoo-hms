import { ImageResponse } from "next/og";
import { NextResponse } from "next/server";
import { createElement } from "react";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHmsApp } from "@/lib/hms/pwa/apps";
import { hmsPwaEnabled } from "@/lib/hms/pwa/flag";
import { appIconPath } from "@/lib/hms/pwa/manifest";

/*
 * A department app's icon for one hotel. The platform is white label: the icon carries the HOTEL'S logo,
 * on the department's colour so Reception and Kitchen still look different. Public (browsers fetch icons
 * without cookies) and harmless: the logo is already public on the hotel's own pages. A hotel with no usable
 * logo (none set, or a format the renderer cannot draw) gets the stock department icon instead.
 */
const FILES = {
  "icon-192.png": { size: 192, tile: 0.68 },
  "icon-512.png": { size: 512, tile: 0.68 },
  // Maskable icons are cropped to a circle or squircle: keep the logo inside the middle 60%.
  "maskable-512.png": { size: 512, tile: 0.52 },
  "apple-touch-icon-180.png": { size: 180, tile: 0.68 },
} as const;

async function logoDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!res.ok || !["image/png", "image/jpeg"].includes(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 2_000_000) return null;
    return `data:${type};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ slug: string; dept: string; file: string }> }) {
  const { slug, dept, file } = await params;
  const spec = FILES[file as keyof typeof FILES];
  const app = getHmsApp(dept);
  const tenant = spec && app && /^[a-z0-9-]{1,80}$/i.test(slug) ? await getHotelTenantBySlug(slug) : null;
  if (!spec || !app || !tenant || !hmsPwaEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const stock = () => NextResponse.redirect(new URL(appIconPath(app, file.replace(".png", "") as Parameters<typeof appIconPath>[1]), req.url), { status: 307, headers: { "Cache-Control": "public, max-age=300" } });

  const logoUrl = typeof tenant.logo_url === "string" ? tenant.logo_url.trim() : "";
  if (!/^https?:\/\//i.test(logoUrl) && !logoUrl.startsWith("/")) return stock();
  const data = await logoDataUrl(logoUrl.startsWith("/") ? new URL(logoUrl, req.url).toString() : logoUrl);
  if (!data) return stock();

  const { size, tile } = spec;
  const tilePx = Math.round(size * tile);
  const inner = Math.round(tilePx * 0.78);
  const image = createElement("img", { src: data, width: inner, height: inner, style: { objectFit: "contain" } });
  const tileEl = createElement(
    "div",
    { style: { display: "flex", alignItems: "center", justifyContent: "center", width: tilePx, height: tilePx, background: "#ffffff", borderRadius: Math.round(tilePx * 0.22) } },
    image,
  );
  const root = createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size, background: app.themeColor } }, tileEl);

  const response = new ImageResponse(root, { width: size, height: size });
  response.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
  return response;
}
