import { getHmsApp, shortcutPath, type HmsApp } from "@/lib/hms/pwa/apps";

/** Everything the department app files are served from. */
export function appIconPath(app: HmsApp, file: "icon-192" | "icon-512" | "maskable-512" | "apple-touch-icon-180" | "monochrome-512") {
  return `/images/apps/${app.id}/${file}.png`;
}

/** The icon for this hotel's copy of an app: the hotel's own logo on the department colour (stock icon if no logo). */
export function hotelIconPath(slug: string, app: HmsApp, file: "icon-192" | "icon-512" | "maskable-512" | "apple-touch-icon-180") {
  return `/hms/${slug}/app/${app.id}/icon/${file}.png`;
}

export function appManifestPath(slug: string, appId: string) {
  return `/hms/${slug}/app/${appId}/manifest.webmanifest`;
}

export function appInstallPath(slug: string, appId: string) {
  return `/hms/${slug}/install/${appId}`;
}

/** start_url: the department home, tagged so launches from the app can be told from browser visits. */
export function appStartUrl(slug: string, app: HmsApp) {
  return `${app.homePath(slug)}?source=pwa&app=${app.id}`;
}

/**
 * The web app manifest for one department of one hotel. Public (browsers fetch it without cookies),
 * so it holds only the department's own branding and entry points: no hotel name, no people, no data.
 * `id` is unique per hotel and department, so Reception and Kitchen are two apps on one PC.
 */
export function buildHmsAppManifest(slug: string, app: HmsApp) {
  const scope = `/hms/${slug}/`;
  const icon = (file: Parameters<typeof hotelIconPath>[2], sizes: string, purpose: string) => ({
    src: hotelIconPath(slug, app, file),
    sizes,
    type: "image/png",
    purpose,
  });
  return {
    id: `/hms/${slug}/app/${app.id}`,
    name: app.name,
    short_name: app.shortName,
    description: app.description,
    start_url: appStartUrl(slug, app),
    scope,
    display: "standalone",
    // Desktop: opening the app again (start menu, login auto-start, a link) brings the open window forward
    // instead of stacking a second one. Browsers that do not know the field ignore it.
    launch_handler: { client_mode: "focus-existing" },
    orientation: app.orientation === "portrait" ? "portrait" : "any",
    background_color: app.backgroundColor,
    theme_color: app.themeColor,
    lang: "en",
    dir: "ltr",
    categories: [...app.categories],
    prefer_related_applications: false,
    icons: [
      icon("icon-192", "192x192", "any"),
      icon("icon-512", "512x512", "any"),
      icon("maskable-512", "512x512", "maskable"),
    ],
    shortcuts: app.shortcuts.map((s) => ({
      name: s.name,
      short_name: s.shortName,
      ...(s.description ? { description: s.description } : {}),
      url: `${shortcutPath(slug, s)}?source=pwa-shortcut&app=${app.id}`,
      icons: [{ src: hotelIconPath(slug, app, "icon-192"), sizes: "192x192", type: "image/png" }],
    })),
  };
}

export function manifestAppFor(id: string) {
  return getHmsApp(id);
}
