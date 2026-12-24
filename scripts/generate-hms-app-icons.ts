/**
 * Generates the HMS department app icon sets from one template:
 * the XYVOO shield (white) plus a department glyph in a white badge, on the department colour.
 *
 *   npx tsx scripts/generate-hms-app-icons.ts            -> public/images/apps/{id}/
 *   npx tsx scripts/generate-hms-app-icons.ts --sheet X  -> also writes a contact sheet PNG to X
 *
 * Per app: icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon-180.png, monochrome-512.png.
 * Colours and ids come from src/lib/hms/pwa/apps.ts. Kept untracked (one-off tool).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { HMS_APPS, type HmsAppId } from "../src/lib/hms/pwa/apps";

const ROOT = path.resolve(__dirname, "..");
const SHIELD = path.join(ROOT, "public/images/XYVOO Shield.png");
const OUT = path.join(ROOT, "public/images/apps");

/** 24x24 line glyphs (stroke 2, round caps), one per app. */
const GLYPHS: Record<HmsAppId, string> = {
  reception: `<path d="M3 18h18M5 18a7 7 0 0 1 14 0M12 11V8M10 8h4"/>`,
  housekeeping: `<path d="M3 19V7M3 14h18v5M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.6"/>`,
  events: `<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M12 12.5l1.1 2.2 2.4.35-1.75 1.7.4 2.4L12 18l-2.15 1.15.4-2.4-1.75-1.7 2.4-.35z"/>`,
  restaurant: `<path d="M7 3v8M4 3v5a3 3 0 0 0 6 0V3M7 11v10M17 21V3c-2.5 1.5-3.5 5-3.5 9H17"/>`,
  kitchen: `<path d="M6.5 14a4 4 0 0 1 .8-7.8 5 5 0 0 1 9.4 0 4 4 0 0 1 .8 7.8V20h-11zM6.5 17h11"/>`,
  maintenance: `<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>`,
  stores: `<path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>`,
  purchasing: `<path d="M3 4h2l2.4 11h10.2L20 7H6.4"/><circle cx="9" cy="19.5" r="1.2"/><circle cx="17" cy="19.5" r="1.2"/>`,
  accounts: `<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8.5 6.5h7M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 15h.01M12 15h.01M15.5 15h.01M8.5 18.5h7"/>`,
  cashier: `<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5h.01M18 14.5h.01"/>`,
  hr: `<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>`,
  manager: `<path d="M3 3h8v9H3zM13 3h8v5h-8zM13 12h8v9h-8zM3 16h8v5H3z"/>`,
  outlet: `<path d="M3 9l1.5-5h15L21 9M3 9h18M3 9a3 3 0 0 0 6 0a3 3 0 0 0 6 0a3 3 0 0 0 6 0M5 12v9h14v-9M10 21v-5h4v5"/>`,
};

type Variant = { file: string; size: number; kind: "any" | "maskable" | "apple" | "mono" };
const VARIANTS: Variant[] = [
  { file: "icon-192.png", size: 192, kind: "any" },
  { file: "icon-512.png", size: 512, kind: "any" },
  { file: "maskable-512.png", size: 512, kind: "maskable" },
  { file: "apple-touch-icon-180.png", size: 180, kind: "apple" },
  { file: "monochrome-512.png", size: 512, kind: "mono" },
];

/** The shield's alpha, filled with one colour. */
async function shieldFill(colour: string, width: number) {
  const { data, info } = await sharp(SHIELD)
    .resize({ width })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
  for (let p = 0; p < data.length; p += 4) {
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer({ resolveWithObject: true });
}

function glyphSvg(id: HmsAppId, size: number, colour: string, stroke: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[id]}</svg>`;
}

async function render(id: HmsAppId, bg: string, v: Variant) {
  const S = v.size;
  const mono = v.kind === "mono";
  // Maskable: everything inside the central 60% so any mask shape keeps it.
  const content = v.kind === "maskable" ? 0.6 : 0.8;
  const box = Math.round(S * content);
  const left = Math.round((S - box) / 2);

  const { data: shieldBuf, info } = await shieldFill(mono ? "#000000" : "#FFFFFF", Math.round(box * 0.84));
  const sx = left + Math.round(box * 0.02);
  const sy = left + Math.round((box - info.height) * 0.32);

  // Badge: bottom-right, overlapping the shield.
  const badgeR = Math.round(box * 0.29);
  const bcx = left + box - badgeR;
  const bcy = left + box - badgeR;
  const ring = Math.max(2, Math.round(S * 0.018));
  const glyphSize = Math.round(badgeR * 1.2);
  const glyphColour = mono ? "#000000" : bg;
  const stroke = S >= 256 ? 2.2 : 2.6;

  // Badge ring in the background colour cuts it off cleanly from the shield.
  const badgeSvg = mono
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs><mask id="m"><rect width="${S}" height="${S}" fill="white"/><circle cx="${bcx}" cy="${bcy}" r="${badgeR + ring * 2}" fill="black"/></mask></defs>
       <circle cx="${bcx}" cy="${bcy}" r="${badgeR}" fill="black"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}">
       <circle cx="${bcx}" cy="${bcy}" r="${badgeR + ring}" fill="${bg}"/>
       <circle cx="${bcx}" cy="${bcy}" r="${badgeR}" fill="#FFFFFF"/></svg>`;

  // For the mono icon the shield must also lose the area under the badge ring.
  let shieldLayer = shieldBuf;
  if (mono) {
    const cut = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}"><circle cx="${bcx - sx}" cy="${bcy - sy}" r="${badgeR + ring * 2}" fill="black"/></svg>`,
    );
    shieldLayer = await sharp(shieldBuf)
      .composite([{ input: cut, blend: "dest-out", top: 0, left: 0 }])
      .png()
      .toBuffer();
  }

  const glyph = Buffer.from(glyphSvg(id, glyphSize, glyphColour, mono ? stroke : stroke));
  const glyphLayer: sharp.OverlayOptions = {
    input: glyph,
    left: Math.round(bcx - glyphSize / 2),
    top: Math.round(bcy - glyphSize / 2),
  };
  // Mono: the glyph is knocked out of the black badge so it reads as a hole.
  const monoGlyph: sharp.OverlayOptions = { ...glyphLayer, blend: "dest-out" };

  let base: sharp.Sharp;
  if (mono) {
    base = sharp({ create: { width: S, height: S, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
  } else if (v.kind === "any") {
    const r = Math.round(S * 0.22);
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><rect width="${S}" height="${S}" rx="${r}" fill="${bg}"/></svg>`);
    base = sharp(mask);
  } else {
    base = sharp({ create: { width: S, height: S, channels: 4, background: bg } });
  }

  return base
    .composite([
      { input: shieldLayer, left: sx, top: sy },
      { input: Buffer.from(badgeSvg), left: 0, top: 0 },
      mono ? monoGlyph : glyphLayer,
    ])
    .png()
    .toBuffer();
}

async function main() {
  const sheetArg = process.argv.indexOf("--sheet");
  const sheetPath = sheetArg > -1 ? process.argv[sheetArg + 1] : null;
  const rendered = new Map<HmsAppId, Buffer>();

  // --only <id>: write just that app's files, leaving the others' (tracked) PNGs untouched.
  const onlyArg = process.argv.indexOf("--only");
  const only = onlyArg > -1 ? process.argv[onlyArg + 1] : null;
  for (const app of HMS_APPS) {
    if (only && app.id !== only) continue;
    const dir = path.join(OUT, app.id);
    fs.mkdirSync(dir, { recursive: true });
    for (const v of VARIANTS) {
      const png = await render(app.id, app.themeColor, v);
      fs.writeFileSync(path.join(dir, v.file), png);
      if (v.file === "icon-512.png") rendered.set(app.id, png);
    }
    console.log(`${app.id}: ${VARIANTS.length} files`);
  }

  if (sheetPath) {
    const cols = 5;
    const cell = 232;
    const rows = 2;
    const W = cols * cell + 24;
    const smallH = 150;
    const H = rows * (cell + 60) + smallH * 2 + 40;
    const layers: sharp.OverlayOptions[] = [];
    const labels: string[] = [];
    let i = 0;
    for (const app of HMS_APPS) {
      const x = 12 + (i % cols) * cell;
      const y = 12 + Math.floor(i / cols) * (cell + 60);
      const big = await sharp(rendered.get(app.id)).resize(192).toBuffer();
      layers.push({ input: big, left: x + 20, top: y });
      labels.push(`<text x="${x + 116}" y="${y + 216}" text-anchor="middle" font-family="Segoe UI, Arial" font-size="15" font-weight="600" fill="#111">${app.name}</text><text x="${x + 116}" y="${y + 236}" text-anchor="middle" font-family="Segoe UI, Arial" font-size="13" fill="#555">${app.themeColor}</text>`);
      i++;
    }
    // Small sizes on light and dark strips (home screen 60px, taskbar 32px, tab 20px).
    const stripTop = rows * (cell + 60) + 20;
    for (const [s, dark] of [[0, false], [1, true]] as const) {
      const top = stripTop + s * smallH;
      labels.push(`<rect x="0" y="${top - 8}" width="${W}" height="${smallH}" fill="${dark ? "#0f172a" : "#f1f5f9"}"/>`);
      let j = 0;
      for (const app of HMS_APPS) {
        const px = 12 + j * (cell / 2 - 2);
        for (const [k, size] of [60, 32, 20].entries()) {
          const small = await sharp(rendered.get(app.id)).resize(size).toBuffer();
          layers.push({ input: small, left: px + [0, 0, 0][k], top: top + [0, 66, 104][k] });
        }
        j++;
      }
    }
    // Draw the strips (svg) first, then icons on top.
    const bgSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${labels.join("")}</svg>`);
    await sharp(bgSvg).composite(layers).png().toFile(sheetPath);
    console.log(`sheet: ${sheetPath}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
