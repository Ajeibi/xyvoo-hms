import { getHmsApp } from "@/lib/hms/pwa/apps";

/*
 * The data-free offline shell for one department app: /hms/<hotel>/offline/<department>.
 * A route handler on purpose: it sits outside the hotel layout (which carries the hotel name, menu and
 * the person's name) and has no page data to hydrate, so what the service worker keeps holds nothing
 * private. The page fills itself from the device's own IndexedDB with /hms-offline-shell.js.
 */

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c] as string);

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; dept: string }> }) {
  const { slug, dept } = await params;
  const app = getHmsApp(dept);
  if (!app || !/^[a-z0-9-]{1,80}$/i.test(slug)) return new Response("Not found", { status: 404 });

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="${esc(app.themeColor)}">
<meta name="robots" content="noindex">
<title>${esc(app.name)} - offline</title>
<style>
:root{--theme:${esc(app.themeColor)};--bg:${esc(app.backgroundColor)};--ink:#0f172a}
@media (prefers-color-scheme:dark){:root{--bg:#0f172a;--ink:#f1f5f9}.card{background:#1e293b!important;border-color:#334155!important}.muted{color:#94a3b8!important}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--ink)}
header{display:flex;align-items:center;gap:.75rem;padding:.75rem 1rem;background:var(--theme);color:#fff}
header img{width:36px;height:36px;border-radius:8px}
header strong{font-size:1rem;flex:1}
main{max-width:40rem;margin:0 auto;padding:1rem}
.chip{display:inline-block;padding:.25rem .75rem;border-radius:999px;font-size:.8125rem;font-weight:600}
.chip-off{background:#fef3c7;color:#78350f}.chip-ok{background:#dcfce7;color:#14532d}
.banner{margin:0 0 1rem;padding:.75rem 1rem;border-radius:.75rem;background:#fff;border:1px solid #cbd5e1;color:#0f172a;font-weight:600}
.card{margin:0 0 1rem;padding:1rem;border-radius:.75rem;background:#fff;border:1px solid #e2e8f0}
.card h2{margin:0 0 .25rem;font-size:1rem}.card ul{margin:.5rem 0 0;padding-left:1.25rem}.card li{margin:.25rem 0}
.muted{color:#475569;font-size:.875rem;margin:.25rem 0}
.task{padding:.75rem 0;border-top:1px solid #e2e8f0}.task-head{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.task button{margin-top:.5rem;width:100%}button.small{min-height:36px;padding:.25rem .75rem;margin:0 0 0 .5rem;width:auto}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1rem}
button,a.btn{min-height:44px;padding:.75rem 1.25rem;border-radius:.5rem;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
button{border:0;background:var(--theme);color:#fff}a.btn{border:2px solid var(--theme);color:inherit}
button:focus-visible,a.btn:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
</style>
</head>
<body data-slug="${esc(slug)}" data-dept="${esc(app.id)}">
<header><img src="/images/apps/${esc(app.id)}/icon-192.png" alt=""><strong>${esc(app.name)}</strong><span id="shell-status" class="chip chip-off" role="status">Offline</span></header>
<main>
<p id="shell-copy" class="banner" role="status">Looking for saved data...</p>
<div id="shell-queue"></div>
<div id="shell-saved"></div>
<p class="muted">Money, room assignment and check-in need a connection and are not available here.</p>
<div class="actions">
<button type="button" onclick="location.reload()">Try again</button>
<a id="shell-open" class="btn" href="/hms/${esc(slug)}" hidden>Open the app</a>
</div>
</main>
<script src="/hms-offline-shell.js?v=v2"></script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // The worker only keeps a response that says it is a genuine shell (not a sign-in page it was redirected to).
      "X-HMS-Offline-Shell": "1",
      "Cache-Control": "no-store",
    },
  });
}
