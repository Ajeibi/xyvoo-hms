import { createServerSupabaseClient } from "@/lib/supabase/server";
import { normalizePricingSetup, normalizeRoomTypes } from "@/lib/hms/room-pricing";
import { listSitePhotos } from "./photos";
import { personalizeAureliaPage } from "./personalize-aurelia";
import { replaceSampleContent } from "./sample-content";

/**
 * The templates are static HTML full of sample text (a demo hotel's name, phone number, rooms and
 * prices). A hotel's site serves them with that text swapped for the hotel's own details: its name,
 * contact details and the room types and rates set up in the HMS. Anything the hotel has not filled
 * in is left out rather than shown as a sample.
 */

export type HotelPublicInfo = {
  name: string;
  logoUrl: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  currency: string;
  rooms: { id: string; name: string; maxOccupancy: number; baseRate: number; boardBasis: string; count: number }[];
  checkInTime: string | null;
  checkOutTime: string | null;
  /** The hotel's food and drink outlets with their menus (F&B setup), active ones only. */
  dining: { name: string; type: string; categories: { name: string; items: { name: string; price: number }[] }[] }[];
  /** Photo URLs the hotel uploaded (Website photos in settings). */
  photos: { hero: string | null; gallery: string[]; rooms: Record<string, string[]> };
};

const MEDIA = /<(div|span) class="media(?: [^"]*)?"[^>]*>(?:(?!<\/\1>)[\s\S])*?<\/\1>/g;

/** Puts a photo into a template's .media placeholder (the template's own CSS fills it edge to edge). */
function withPhoto(media: string, url: string, alt: string, extra = "") {
  const open = /^<(div|span) [^>]*>/.exec(media)?.[0] ?? "";
  const tag = media.startsWith("<span") ? "span" : "div";
  return `${open}<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async"${extra}></${tag}>`;
}

/** The sample hotel name each template was built with. */
const TEMPLATE_BRAND: Record<string, string> = { aldwin: "The Aldwin", "coral-tide": "Coral Tide", fernhollow: "Fernhollow", "aurelia-grand": "Aurelia Grand" };

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function loadHotelPublicInfo(
  tenant: { id: string; name: string | null; display_name: string | null; logo_url?: string | null; room_types: unknown; pricing_setup: unknown },
  reservationsEmail: string | null,
): Promise<HotelPublicInfo> {
  let profile: { address: string | null; city: string | null; country: string | null; contact_phone: string | null } | null = null;
  try {
    const { data } = await createServerSupabaseClient().schema("hotel").from("profiles").select("address, city, country, contact_phone").eq("tenant_id", tenant.id).limit(1).maybeSingle();
    profile = data;
  } catch {
    profile = null;
  }
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  const roomTypes = normalizeRoomTypes(tenant.room_types);
  const sitePhotos = await listSitePhotos(tenant.id, roomTypes.map((r) => r.id)).catch(() => null);
  const pricing = normalizePricingSetup(tenant.pricing_setup);
  const dining = await loadDining(tenant.id).catch(() => []);
  return {
    checkInTime: /^\d{1,2}:\d{2}$/.test(pricing.checkInTime) ? pricing.checkInTime : null,
    checkOutTime: pricing.checkOutTime || null,
    dining,
    photos: {
      hero: sitePhotos?.hero[0]?.url ?? null,
      gallery: (sitePhotos?.gallery ?? []).map((p) => p.url),
      rooms: Object.fromEntries(Object.entries(sitePhotos?.rooms ?? {}).map(([id, list]) => [id, list.map((p) => p.url)])),
    },
    name: clean(tenant.display_name) || clean(tenant.name) || "Our hotel",
    logoUrl: /^https?:\/\//i.test(tenant.logo_url || "") ? (tenant.logo_url as string) : null,
    phone: clean(profile?.contact_phone),
    email: clean(reservationsEmail),
    address: clean(profile?.address),
    city: clean(profile?.city),
    country: clean(profile?.country),
    currency: normalizePricingSetup(tenant.pricing_setup).currency,
    rooms: roomTypes.map((r) => ({ id: r.id, name: r.name, maxOccupancy: r.maxOccupancy, baseRate: r.baseRate, boardBasis: r.boardBasis, count: r.rooms })),
  };
}

/** Active outlets, their active categories and the items on sale, in the order set up in F&B. */
async function loadDining(tenantId: string): Promise<HotelPublicInfo["dining"]> {
  const hotel = createServerSupabaseClient().schema("hotel");
  const [outlets, categories, items] = await Promise.all([
    hotel.from("fb_outlets").select("id,name,outlet_type,code").eq("tenant_id", tenantId).eq("is_active", true).order("code"),
    hotel.from("fb_menu_categories").select("id,outlet_id,name,sort_order").eq("tenant_id", tenantId).eq("is_active", true).order("sort_order"),
    hotel.from("fb_menu_items").select("outlet_id,category_id,name,price,sort_order,eighty_sixed_at").eq("tenant_id", tenantId).eq("is_available", true).order("sort_order").limit(2000),
  ]);
  const order: Record<string, number> = { restaurant: 0, bar: 1, room_service: 2 };
  return (outlets.data ?? [])
    .sort((a, b) => (order[a.outlet_type] ?? 9) - (order[b.outlet_type] ?? 9))
    .map((o) => ({
      name: String(o.name),
      type: String(o.outlet_type),
      categories: (categories.data ?? [])
        .filter((c) => c.outlet_id === o.id)
        .map((c) => ({
          name: String(c.name),
          items: (items.data ?? []).filter((i) => i.category_id === c.id && !i.eighty_sixed_at).map((i) => ({ name: String(i.name), price: Number(i.price) || 0 })),
        }))
        .filter((c) => c.items.length > 0),
    }));
}

export function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "NGN", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return String(Math.round(amount));
  }
}

/** Removes the <p> or <li> that holds a placeholder the hotel has no value for. */
function dropBlockWith(html: string, token: string) {
  const t = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The contact page's "detail" rows are a div holding a div.
  html = html.replace(new RegExp(`<div class="detail">(?:(?!<div class="detail">)[\\s\\S])*?${t}[\\s\\S]*?</div></div>\\s*`, "g"), "");
  return html.replace(new RegExp(`<(p|li)\\b[^>]*>(?:(?!</\\1>)[\\s\\S])*?${t}(?:(?!</\\1>)[\\s\\S])*?</\\1>`, "g"), "");
}

function roomCard(card: string, room: HotelPublicInfo["rooms"][number], info: HotelPublicInfo, tone: number) {
  const currency = info.currency;
  let out = card;
  const name = esc(room.name);
  const cover = info.photos.rooms[room.id]?.[0];
  if (cover) out = out.replace(MEDIA, (m) => withPhoto(m, cover, room.name));
  out = out.replace(/<span class="tag">[^<]*<\/span>/g, "");
  out = out.replace(/(class="room-card-h__title"><a href=")[^"]*(">)[^<]*(<\/a>)/, `$1room.html?room=${encodeURIComponent(room.id)}$2${name}$3`);
  out = out.replace(/(<span class="media__label">)[^<]*(<\/span>)/, `$1${name}$2`);
  out = out.replace(/tone-\d/, `tone-${tone}`);
  // Only what the HMS knows: how many it sleeps. Bed type and size are the sample's.
  out = out.replace(/<li>(?:(?!<\/li>)[\s\S])*?icons\.svg#(?:bed|ruler)(?:(?!<\/li>)[\s\S])*?<\/li>\s*/g, "");
  out = out.replace(/Sleeps \d+/, `Sleeps ${room.maxOccupancy}`);
  out = out.replace(/(<p class="room-card-h__summary">)[^<]*(<\/p>)/, `$1${esc(room.boardBasis)}. Sleeps up to ${room.maxOccupancy} ${room.maxOccupancy === 1 ? "guest" : "guests"}.$2`);
  if (room.baseRate > 0) out = out.replace(/(<p class="room-price">From <strong>)[^<]*(<\/strong>)/, `$1${esc(money(room.baseRate, currency))}$2`);
  else out = out.replace(/<p class="room-price">[\s\S]*?<\/p>\s*/, "");
  out = out.replace(/(<a class="btn[^"]*" href=")[^"]*(" data-carry-stay>Book<span class="visually-hidden"> )[^<]*(<\/span>)/, `$1book.html?room=${encodeURIComponent(room.id)}$2${name}$3`);
  out = out.replace(/(<a class="link-arrow" href=")[^"]*(">Details<span class="visually-hidden"> of )[^<]*(<\/span>)/, `$1room.html?room=${encodeURIComponent(room.id)}$2${name}$3`);
  return out;
}

/** The single-room page, filled from the room type named in ?room= (the first room type when it is missing or unknown). */
function personalizeRoomPage(html: string, info: HotelPublicInfo, roomId: string | null) {
  const room = info.rooms.find((r) => r.id === roomId) ?? info.rooms[0];
  if (!room) return html;
  const name = esc(room.name);
  const guests = `${room.maxOccupancy} ${room.maxOccupancy === 1 ? "guest" : "guests"}`;
  let out = html;

  const description = `${name} at {HOTEL}: ${esc(room.boardBasis)}, for up to ${guests}. Book direct.`;
  out = out.replace(/(<title>)[^<]*(<\/title>)/, `$1${name} | {HOTEL}$2`);
  out = out.replace(/(<meta (?:name="description"|property="og:description") content=")[^"]*(")/g, `$1${description}$2`);
  out = out.replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${name} | {HOTEL}$2`);
  out = out.replace(/(<span aria-current="page">)[^<]*(<\/span>)/, `$1${name}$2`);
  out = out.replace(/(<ul class="thumbs" aria-label=")[^"]*( photos">)/, `$1${name}$2`);
  out = out.replace(/(<div class="pdp__head">\s*)<p class="eyebrow">[^<]*<\/p>\s*/, "$1");
  out = out.replace(/(<h1 class="h-page">)[^<]*(<\/h1>)/, `$1${name}$2`);
  out = out.replace(/<ul class="room-facts">[\s\S]*?<\/ul>/, (facts) => facts.replace(/<li>(?:(?!<\/li>)[\s\S])*?icons\.svg#(?:bed|ruler)(?:(?!<\/li>)[\s\S])*?<\/li>\s*/g, ""));
  out = out.replace(/Sleeps \d+/, `Sleeps ${room.maxOccupancy}`);
  out =
    room.baseRate > 0
      ? out.replace(/(<p class="pdp__price">)[^<]*(<small>)[^<]*(<\/small>)/, `$1From ${esc(money(room.baseRate, info.currency))} $2a night, taxes shown when you choose dates$3`)
      : out.replace(/<p class="pdp__price">[\s\S]*?<\/p>\s*/, "");
  out = out.replace(/(<div class="pdp__info">[\s\S]*?<p class="body-copy">)[^<]*(<\/p>)/, `$1${esc(room.boardBasis)}. Sleeps up to ${guests}.$2`);
  out = out.replace(/(<input type="hidden" name="room" value=")[^"]*(")/, `$1${esc(room.id)}$2`);

  // What the HMS does not hold (amenities, size, view) is not claimed.
  out = out.replace(/<section aria-labelledby="amenities-title">[\s\S]*?<\/section>\s*/, "");
  out = out.replace(/(<summary>About the room[\s\S]*?<div class="accordion__body">)[\s\S]*?(<\/div>)/, `$1<p>${name}: ${esc(room.boardBasis)}, for up to ${guests}.</p>$2`);
  out = out.replace(/(<summary>What's included[\s\S]*?<div class="accordion__body">)[\s\S]*?(<\/div>)/, `$1<ul><li>${esc(room.boardBasis)}</li></ul>$2`);
  out = out.replace(/(<summary>Policies[\s\S]*?<div class="accordion__body">)[\s\S]*?(<\/div>)/, `$1<p>The cancellation terms and any deposit for your dates are shown before you book. <a href="terms.html">Booking terms</a></p>$2`);

  // This room's photos: the big picture and the thumbnails (clicking one shows it in the big picture).
  const shots = info.photos.rooms[room.id] ?? [];
  if (shots.length > 0) {
    out = out.replace(/<div class="media gallery-main[^"]*"[^>]*>[\s\S]*?<\/div>/, (m) => withPhoto(m, shots[0], room.name, ' fetchpriority="high" data-gallery-img'));
    if (shots.length === 1) {
      out = out.replace(/<ul class="thumbs"[\s\S]*?<\/ul>\s*/, "");
    } else {
      let i = 0;
      out = out.replace(/<ul class="thumbs"[^>]*>[\s\S]*?<\/ul>/, (list) =>
        list.replace(/<li><button class="thumb"([^>]*)>(<span class="media[^>]*>[^]*?<\/span>)<\/button><\/li>\s*/g, (_m, attrs: string, media: string) => {
          const url = shots[i++];
          return url ? `<li><button class="thumb"${attrs} data-photo="${esc(url)}">${withPhoto(media, url, "")}</button></li>\n            ` : "";
        }),
      );
      out = out.replace("</body>", `<script>document.querySelectorAll("[data-photo]").forEach(function(b){b.addEventListener("click",function(){var i=document.querySelector("[data-gallery-img]");if(i)i.src=b.getAttribute("data-photo")})})</script></body>`);
    }
  }

  // Other rooms: the hotel's other room types.
  const others = info.rooms.filter((r) => r.id !== room.id).slice(0, 3);
  const first = /<li>\s*(<article class="room-card-h">[\s\S]*?<\/article>)\s*<\/li>/.exec(out);
  if (!first) return out;
  if (others.length === 0) return out.replace(/<section class="section section--tight-top" aria-labelledby="other-title">[\s\S]*?<\/section>\s*/, "");
  const cards = others.map((r, i) => `<li>${roomCard(first[1], r, info, (i % 4) + 2)}</li>`).join("\n          ");
  let done = false;
  return out.replace(/<li>\s*<article class="room-card-h">[\s\S]*?<\/article>\s*<\/li>/g, () => (done ? "" : ((done = true), cards)));
}

/**
 * The availability page lists the template's sample rooms at sample prices. This puts the hotel's
 * room types in their place, each with its "from" price; the live script then swaps in the rate
 * plans and totals for the dates the guest chose (see LIVE_RATES_SCRIPT).
 */
export function availabilityList(html: string, info: HotelPublicInfo) {
  const start = html.indexOf('<ul class="avail-list">');
  if (start < 0) return html;
  const sectionEnd = html.indexOf("</section>", start);
  const end = html.lastIndexOf("</ul>", sectionEnd);
  if (sectionEnd < 0 || end < start) return html;
  const cards = info.rooms
    .map((r, i) => {
      const id = encodeURIComponent(r.id);
      const name = esc(r.name);
      const photo = info.photos.rooms[r.id]?.[0];
      const media = photo
        ? `<div class="media tone-${(i % 4) + 2} avail-card__media" aria-hidden="true"><img src="${esc(photo)}" alt="" loading="lazy" decoding="async"></div>`
        : `<div class="media tone-${(i % 4) + 2} avail-card__media" aria-hidden="true"><span class="media__label">${name}</span></div>`;
      return `<li class="avail-card" data-room-id="${esc(r.id)}">
            ${media}
            <div class="avail-card__body">
              <h2 class="h-card"><a class="plain-link" href="room.html?room=${id}">${name}</a></h2>
              <ul class="room-facts"><li><svg class="icon" aria-hidden="true" focusable="false"><use href="icons.svg#users"></use></svg>Sleeps ${r.maxOccupancy}</li></ul>
              <ul class="rate-list" aria-label="Rates for ${name}">
                <li class="rate-row">
                  <div><p class="rate-row__name">${esc(r.boardBasis)}</p><p class="rate-row__desc">Choose your dates to see the price for your stay</p></div>
                  <p class="rate-row__price"><strong>From ${esc(money(r.baseRate, info.currency))}</strong> <span>/ night</span></p>
                  <a class="btn btn--primary btn--sm" href="book.html?room=${id}" data-carry-stay>Select<span class="visually-hidden"> ${name}</span></a>
                </li>
              </ul>
            </div>
          </li>`;
    })
    .join("\n          ");
  let out = `${html.slice(0, start)}<ul class="avail-list">\n          ${cards}\n        ${html.slice(end)}`;
  out = out.replace(/(<p class="availability-note">[\s\S]*?<\/svg>)[^<]*(<\/p>)/, "$1Choose your dates to see which rooms are free and the price for your stay.$2");
  return out;
}

/** The booking form's room list: the hotel's room types. */
export function bookRoomOptions(html: string, info: HotelPublicInfo) {
  if (info.rooms.length === 0) return html;
  const options = info.rooms
    .map((r) => `<option value="${esc(r.id)}" data-rate="${r.baseRate}" data-name="${esc(r.name)}">${esc(r.name)} (from ${esc(money(r.baseRate, info.currency))} a night)</option>`)
    .join("\n                  ");
  return html.replace(/(<select class="select" id="bk-room" name="room">)[\s\S]*?(<\/select>)/, `$1\n                  ${options}\n              $2`);
}

export function personalizeHotelPage(html: string, templateId: string, info: HotelPublicInfo, file: string, roomId: string | null = null): string {
  // Aurelia Grand is converted from a Tailwind site, so its markup has its own personalizer.
  if (templateId === "aurelia-grand") return personalizeAureliaPage(html, info, file, roomId);
  let out = file === "room.html" ? personalizeRoomPage(html, info, roomId) : html;

  out = out.split("{HOTEL}").join(esc(info.name));

  // "You're viewing a template" banner.
  out = out.replace(/<div class="preview-notice"[\s\S]*?<\/div>\s*/, "");

  // The hotel's logo in place of the template's icon, and as the tab icon and share image.
  if (info.logoUrl) {
    const src = esc(info.logoUrl);
    out = out.replace(/<svg class="logo__icon"[^>]*>[\s\S]*?<\/svg>/g, `<img class="logo__icon" src="${src}" alt="" style="height:2.5rem;width:auto;max-width:6rem;object-fit:contain">`);
    out = out.replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${src}">`);
    out = out.replace(/(<meta property="og:image" content=")[^"]*(")/, `$1${src}$2`);
  }
  // Sample descriptions in the page head.
  if (file !== "room.html") {
    const description = `Book direct with ${esc(info.name)}: live rooms and prices, and nothing to pay online.`;
    out = out.replace(/(<meta (?:name="description"|property="og:description") content=")[^"]*(")/g, `$1${description}$2`);
    out = out.replace(/(<title>)[^<]*\|[^<]*(<\/title>)/, `$1${esc(info.name)}$2`);
    out = out.replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(info.name)}$2`);
  }

  // The header's Rooms menu links to one sample room.
  if (info.rooms[0]) {
    const r0 = info.rooms[0];
    out = out.replace(/(<ul class="subnav" id="sub-rooms">[\s\S]*?)<li><a href="room\.html"[^>]*>[^<]*<\/a><\/li>/, `$1<li><a href="room.html?room=${encodeURIComponent(r0.id)}">${esc(r0.name)}</a></li>`);
  }

  const brand = TEMPLATE_BRAND[templateId];
  if (brand) out = out.split(brand).join(esc(info.name));

  // Contact details.
  if (info.phone) {
    const digits = info.phone.replace(/[^\d+]/g, "");
    out = out.replace(/href="tel:[^"]*"/g, `href="tel:${esc(digits)}"`).split("[Phone number]").join(esc(info.phone));
  } else {
    out = dropBlockWith(out, "[Phone number]");
  }
  if (info.email) {
    out = out.replace(/href="mailto:[^"]*"/g, `href="mailto:${esc(info.email)}"`).split("[Email address]").join(esc(info.email));
  } else {
    out = dropBlockWith(out, "[Email address]");
  }
  out = out.replace(/\[Street address\](<br>)?\s*\[Town\](?:,\s*)?\[Postcode\]/g, () => {
    const place = [info.city, info.country].filter(Boolean).map((p) => esc(p as string)).join(", ");
    return [info.address ? esc(info.address) : "", place].filter(Boolean).join("<br>") || "Contact the hotel for directions";
  });
  // Getting-here directions are the sample's; the HMS holds none.
  out = out.replace(/<section class="section section--tight-top" id="getting-here"[\s\S]*?<\/section>\s*/, "");

  // Rooms: the hotel's own room types, from its first card as the pattern.
  if (info.rooms.length > 0 && (file === "index.html" || file === "rooms.html")) {
    const limit = file === "index.html" ? 3 : info.rooms.length;
    const item = /<li>\s*(<article class="room-card-h">[\s\S]*?<\/article>)\s*<\/li>/g;
    const first = item.exec(out);
    if (first) {
      const pattern = first[1];
      const rooms = info.rooms.slice(0, limit);
      const cards = rooms.map((r, i) => `<li>${roomCard(pattern, r, info, (i % 4) + 2)}</li>`).join("\n          ");
      let done = false;
      // The first list gets every card, any further sample card goes.
      out = out.replace(/<li>\s*<article class="room-card-h">[\s\S]*?<\/article>\s*<\/li>/g, () => {
        if (done) return "";
        done = true;
        return cards;
      });
    }
    // The "browse by type" tiles on the home page.
    out = out.replace(/(<ul class="room-tiles">)[\s\S]*?(<\/ul>)/, (_m, open: string, close: string) => {
      const tiles = info.rooms
        .slice(0, 5)
        .map((r, i) => `<li><a class="room-tile" href="rooms.html"><span class="media tone-${(i % 4) + 2} room-tile__media" aria-hidden="true">${info.photos.rooms[r.id]?.[0] ? `<img src="${esc(info.photos.rooms[r.id][0])}" alt="" loading="lazy" decoding="async">` : ""}</span><span class="room-tile__label"><strong>${esc(r.name)}</strong><span>${r.count} ${r.count === 1 ? "room" : "rooms"}</span></span></a></li>`)
        .join("\n          ");
      return `${open}${tiles}${close}`;
    });
  }

  if (file === "availability.html" && info.rooms.length > 0) out = availabilityList(out, info);

  // The booking form's room list: the hotel's room types. With the sample rooms left in, a link
  // that names one of the hotel's rooms (book.html?room=standard) picks no option at all, and the
  // template's script stops before the live prices load.
  if (file === "book.html") out = bookRoomOptions(out, info);

  out = replaceSampleContent(out, info, file);

  // The main photo, then the gallery photos in the other picture spots (restaurant, lobby and so on).
  let hero = info.photos.hero;
  let heroPlaced = false;
  out = out.replace(MEDIA, (m) => {
    if (hero && /class="media [^"]*hero[^"]*__media/.test(m)) {
      const photo = hero;
      hero = null;
      heroPlaced = true;
      return withPhoto(m, photo, info.name, ' fetchpriority="high"');
    }
    return m;
  });
  // The templates' heroes are plain colour under dark text; over a photo the words need a dark scrim and light type.
  if (heroPlaced) {
    out = out.replace(
      "</head>",
      `<style>[class*="hero-"][class*="__media"]::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.62),rgba(0,0,0,.28))}[class*="hero-"][class*="__content"] :is(h1,.eyebrow,.lead){color:#fff!important}</style>\n</head>`,
    );
  }
  if (info.photos.gallery.length > 0 && file !== "room.html") {
    let n = 0;
    out = out.replace(MEDIA, (m) => {
      if (m.includes("<img") && !m.includes("<!--")) return m;
      if (/room-card-h__media|room-tile__media|hero[^"]*__media/.test(m)) return m;
      return withPhoto(m, info.photos.gallery[n++ % info.photos.gallery.length], info.name);
    });
  }
  return out;
}
