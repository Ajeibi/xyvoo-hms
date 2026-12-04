import type { HotelPublicInfo } from "./personalize";

/**
 * The templates' sample copy that the HMS has nothing to replace with: reviews, offers, a spa, the
 * neighbourhood, a made-up restaurant. A hotel's site shows what the HMS does hold (its outlets and
 * menu, rooms, check-in times, address) and leaves the rest out rather than showing it as a sample.
 */

/** Template pages that are only sample copy. A hotel's site doesn't serve or link to them. */
export const SAMPLE_ONLY_PAGES = ["offers.html", "wellness.html", "experiences.html", "facilities.html"] as const;

/** Pages whose [placeholders] are filled in by the template's script, not by the server. */
const SCRIPT_FILLED_PAGES = new Set(["booking-confirmation.html", "manage-booking.html"]);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const SAMPLE_PAGE_LINK = new RegExp(`href="(?:${SAMPLE_ONLY_PAGES.map((p) => p.replace(".", "\\.")).join("|")})(?:[#?][^"]*)?"`);

const OUTLET_LABEL: Record<string, string> = { restaurant: "Restaurant", bar: "Bar", room_service: "Room service" };

function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "NGN", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return String(Math.round(amount));
  }
}

function listWords(words: string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "14:00" → "2pm", "12:30" → "12:30pm". */
function clock(time: string) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const h = Number(m[1]);
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m[2] === "00" ? `${h12}${suffix}` : `${h12}:${m[2]}${suffix}`;
}

/** Each `<section>…</section>` (sections in these templates don't nest), with a test on its contents. */
function dropSections(html: string, test: (section: string) => boolean) {
  return html.replace(/<section\b[^>]*>[\s\S]*?<\/section>\s*/g, (s) => (test(s) ? "" : s));
}

/** Where the hotel is, in a few words: the first part of the address, or the city. */
function shortPlace(info: HotelPublicInfo) {
  const first = info.address?.split(",").slice(0, 2).join(",").trim();
  return first || info.city || null;
}

function venueArticle(pattern: string, outlet: HotelPublicInfo["dining"][number], info: HotelPublicInfo) {
  const kinds = outlet.categories.map((c) => c.name).slice(0, 4);
  const summary = kinds.length > 0 ? `${listWords(kinds)}${outlet.categories.length > 4 ? " and more" : ""}.` : "Ask at reception for today's menu.";
  const menu = outlet.categories
    .filter((c) => c.items.length > 0)
    .map(
      (c) =>
        `<details class="menu-cat"><summary>${esc(c.name)} <span>(${c.items.length})</span></summary><ul class="menu-list">${c.items
          .map((i) => `<li><span>${esc(i.name)}</span>${i.price > 0 ? `<strong>${esc(money(i.price, info.currency))}</strong>` : ""}</li>`)
          .join("")}</ul></details>`,
    )
    .join("");
  let out = pattern;
  const label = OUTLET_LABEL[outlet.type] ?? "Dining";
  out = out.replace(/<p class="eyebrow">[^<]*<\/p>\s*/, label.toLowerCase() === outlet.name.toLowerCase() ? "" : `<p class="eyebrow">${esc(label)}</p>`);
  out = out.replace(/(<h2 class="h-card">)[^<]*(<\/h2>)/, `$1${esc(outlet.name)}$2`);
  out = out.replace(/(<p class="body-copy">)[^<]*(<\/p>)/, `$1${esc(summary)}$2`);
  out = out.replace(/<dl class="spec">[\s\S]*?<\/dl>/, menu ? `<div class="menu-cats">${menu}</div>` : "");
  out = out.replace(/<span class="media__label"[^>]*>[\s\S]*?<\/span>/, "");
  return out;
}

const MENU_STYLE = `<style>.menu-cats{margin-top:1rem;display:grid;gap:.5rem}.menu-cat{border-top:1px solid rgba(0,0,0,.12);padding-top:.5rem}.menu-cat summary{cursor:pointer;font-weight:600}.menu-cat summary span{font-weight:400;opacity:.6}.menu-list{list-style:none;margin:.5rem 0 0;padding:0;display:grid;gap:.35rem}.menu-list li{display:flex;justify-content:space-between;gap:1rem;font-size:.95rem}.menu-list strong{white-space:nowrap;font-weight:600}</style>`;

export function replaceSampleContent(html: string, info: HotelPublicInfo, file: string): string {
  let out = html;
  const outlets = info.dining.filter((o) => o.type !== "room_service");
  const outletNames = outlets.map((o) => o.name);

  // Links to the sample-only pages, in menus and footers; a section whose button leads there is a sample promo.
  out = out.replace(/<li\b[^>]*>(?:(?!<\/?li\b)[\s\S])*?<\/li>\s*/g, (li) => (SAMPLE_PAGE_LINK.test(li) ? "" : li));
  out = dropSections(out, (s) => /<a class="btn[^"]*"[^>]*href="(?:offers|wellness|experiences)\.html/.test(s) || /aria-labelledby="(?:exp|promise)-title"/.test(s));

  out = out.replace(/<a class="btn[^"]*" href="(?:offers|wellness|experiences)\.html[^"]*"[^>]*>[\s\S]*?<\/a>\s*/g, "");

  // Reviews: the HMS holds none the hotel has published, so the sample quotes go.
  out = dropSections(out, (s) => s.includes("[Guest name]"));

  // Table bookings aren't taken online yet: the form only pretended to send.
  out = dropSections(out, (s) => /id="table-title"/.test(s));
  out = out.replace(/<a class="link-arrow" href="dining\.html#table-title">[\s\S]*?<\/a>/g, "");

  // Reply times and wellness facilities are the sample hotel's.
  out = out.replace(/reply within (?:\d+ hours \([^)]*\)|one working day)/g, "reply as soon as we can");
  out = out.replace(/<option>(?:Gym|Hot tubs) and wellbeing<\/option>\s*/g, "");

  // Rooms page: the sample's promises about every room (rain showers, gym access and so on).
  if (file === "rooms.html") {
    const priced = info.rooms.map((r) => r.baseRate).filter((n) => n > 0);
    const from = priced.length > 0 ? `, from ${money(Math.min(...priced), info.currency)} a night` : "";
    out = out.replace(/(<section\b[^>]*>(?:(?!<\/section>)[\s\S])*?<p class="lead">)[^<]*(<\/p>)/, `$1${esc(`${info.rooms.length} room ${info.rooms.length === 1 ? "type" : "types"}${from}. Book direct and pay at the hotel.`)}$2`);
    out = out.replace(/(<h2>Need a hand choosing\?<\/h2>\s*<p>)[\s\S]*?(<\/p>)/, `$1Not sure which room suits you? <a href="contact.html">Ask our team</a> and we'll help you choose.$2`);
  }

  // Booking form: the hotel's own check-in and check-out times.
  if (file === "book.html") {
    if (info.checkInTime) out = out.replace(/(<p class="hint" id="bk-in-hint">)[^<]*(<\/p>)/, `$1From ${clock(info.checkInTime)}$2`);
    if (info.checkOutTime) out = out.replace(/(<p class="hint" id="bk-out-hint">)[^<]*(<\/p>)/, `$1By ${clock(info.checkOutTime)}$2`);
  }

  if (file === "booking-confirmation.html" && info.checkInTime && info.checkOutTime) {
    out = out.replace(/<p>Check-in from [^<]*<br>Check-out by [^<]*<\/p>/, `<p>Check-in from ${clock(info.checkInTime)}<br>Check-out by ${clock(info.checkOutTime)}</p>`);
  }

  // The home page's "why stay" strip.
  const place = shortPlace(info);
  out = out.replace(/<li class="trust__item">[\s\S]*?<\/li>/g, (item) => {
    if (item.includes("icons.svg#pin")) {
      return place ? item.replace(/(<p class="trust__title">)[^<]*(<\/p>)/, `$1${esc(info.city ? `In ${info.city}` : "Our location")}$2`).replace(/(<p class="trust__text">)[^<]*(<\/p>)/, `$1${esc(place)}$2`) : "";
    }
    if (item.includes("icons.svg#utensils")) {
      if (outletNames.length === 0) return "";
      return item.replace(/(<p class="trust__title">)[^<]*(<\/p>)/, `$1${esc(listWords(outlets.map((o) => OUTLET_LABEL[o.type] ?? o.name)).replace(/^./, (c) => c.toUpperCase()))}$2`).replace(/(<p class="trust__text">)[^<]*(<\/p>)/, `$1${esc(info.dining.some((o) => o.type === "room_service") ? "Room service available" : "On site")}$2`);
    }
    return item;
  });

  // The home page's eat-and-drink teaser.
  out = out.replace(/<section\b[^>]*aria-labelledby="dine-title"[^>]*>[\s\S]*?<\/section>\s*/, (s) => {
    if (outletNames.length === 0) return "";
    return s
      .replace(/(id="dine-title">)[^<]*(<)/, `$1${esc(`Eat and drink at ${info.name}`)}$2`)
      .replace(/(<p class="body-copy">)[^<]*(<\/p>)/, `$1${esc(`${listWords(outletNames)}${info.dining.some((o) => o.type === "room_service") ? ", with room service to your door" : ""}.`)}$2`);
  });

  // Dining: the hotel's outlets and their menus, from F&B.
  if (file === "dining.html") {
    const venue = /<article class="venue">[\s\S]*?<\/article>/.exec(out);
    if (venue) {
      const venues = info.dining.length > 0 ? info.dining.map((o) => venueArticle(venue[0], o, info)).join("\n        ") : "";
      let done = false;
      out = out.replace(/<article class="venue">[\s\S]*?<\/article>\s*/g, () => (done ? "" : ((done = true), venues)));
      out = out.replace("</head>", `${MENU_STYLE}\n</head>`);
    }
    out = out.replace(/(<h1 class="h-page" id="page-title">[^<]*<\/h1>\s*<p class="lead">)[^<]*(<\/p>)/, `$1${esc(outletNames.length > 0 ? `${listWords(outletNames)} at ${info.name}. Prices are per item.` : `Ask at reception about food and drink at ${info.name}.`)}$2`);
  }

  // About: what the HMS knows, in place of the sample story and figures.
  if (file === "about.html") {
    const totalRooms = info.rooms.reduce((n, r) => n + r.count, 0);
    const priced = info.rooms.filter((r) => r.baseRate > 0).map((r) => r.baseRate);
    const story = [
      `${info.name}${place ? ` is at ${place}${info.city && !place.includes(info.city) ? `, ${info.city}` : ""}` : ""}.`,
      totalRooms > 0 ? `We have ${totalRooms} rooms across ${info.rooms.length} room ${info.rooms.length === 1 ? "type" : "types"}.` : "",
      outletNames.length > 0 ? `Guests can eat and drink at ${listWords(outletNames)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    out = out.replace(/(<h1 class="h-page" id="page-title">)[^<]*(<\/h1>)/, `$1${esc(`About ${info.name}`)}$2`);
    out = out.replace(/(<p class="lead">)\[[^<]*(<\/p>)/, `$1${esc(story)}$2`);
    const figures = [
      totalRooms > 0 ? [String(totalRooms), "Rooms"] : null,
      info.rooms.length > 0 ? [String(info.rooms.length), info.rooms.length === 1 ? "Room type" : "Room types"] : null,
      priced.length > 0 ? [money(Math.min(...priced), info.currency), "Rooms from, a night"] : null,
      info.checkInTime ? [clock(info.checkInTime), "Check-in from"] : null,
    ].filter((f): f is string[] => Boolean(f));
    out = out.replace(/<ul class="figures">[\s\S]*?<\/ul>/, figures.length > 0 ? `<ul class="figures">${figures.map(([a, b]) => `<li><strong>${esc(a)}</strong><span>${esc(b)}</span></li>`).join("")}</ul>` : "");
    // "Our approach" is the sample's own story.
    out = dropSections(out, (s) => /aria-labelledby="design-title"/.test(s));
    // The page's picture: the hotel's main photo.
    const photo = info.photos.hero ?? info.photos.gallery[0];
    out = out.replace(/(<div class="page-hero__media[^"]*"[^>]*>)[\s\S]*?(<\/div>)/, photo ? `$1<img src="${esc(photo)}" alt="${esc(info.name)}" style="width:100%;height:100%;object-fit:cover">$2` : "$1$2");
  }

  // FAQs: the hotel's own check-in and check-out times and address; answers that are the sample's own policies go.
  if (file === "faqs.html") {
    if (info.checkInTime && info.checkOutTime) {
      out = out.replace(/(<summary>What time are check-in and check-out\?[\s\S]*?<\/summary>\s*<p class="accordion__body">)[^<]*(<\/p>)/, `$1Check-in is from ${clock(info.checkInTime)} and check-out is by ${clock(info.checkOutTime)}. Ask about early check-in or late check-out when you book.$2`);
    }
    const where = [info.address, info.city && !info.address?.includes(info.city) ? info.city : null].filter(Boolean).join(", ");
    out = out.replace(/(<summary>When do I pay\?[\s\S]*?<\/summary>\s*<p class="accordion__body">)[^<]*(<\/p>)/, "$1You pay at the hotel when you check in. Nothing is taken online when you book.$2");
    out = out.replace(/(<summary>How do I get to you\?[\s\S]*?<\/summary>\s*<p class="accordion__body">)[\s\S]*?(<\/p>)/, where ? `$1We're at ${esc(where)}.${info.phone ? ` Call us on ${esc(info.phone)} for directions.` : ""}$2` : "$1Contact us for directions.$2");
    out = out.replace(/<details>(?:(?!<\/details>)[\s\S])*?(?:Family Room|car park|confirm within|bring my dog|Can I cancel|cancel free)(?:(?!<\/details>)[\s\S])*?<\/details>\s*/g, "");
  }

  // Gallery: the captions name the sample's rooms and restaurant.
  if (file === "gallery.html") {
    const shots = info.photos.gallery;
    if (shots.length > 0) {
      const item = /<li><figure class="gallery-item">[\s\S]*?<\/figure><\/li>/.exec(out)?.[0];
      if (item) {
        const items = shots.map((url) => item.replace(/<div class="media([^"]*)"[^>]*>[\s\S]*?<\/div>/, `<div class="media$1"><img src="${esc(url)}" alt="${esc(info.name)}" loading="lazy" decoding="async"></div>`).replace(/<figcaption>[\s\S]*?<\/figcaption>/, ""));
        out = out.replace(/(<ul class="photo-grid">)[\s\S]*?(<\/ul>)/, `$1${items.join("\n          ")}$2`);
      }
    }
    out = out.replace(/<figcaption>[^<]*<\/figcaption>/g, "");
  }

  // Anything else still holding a [placeholder] is the sample's; it goes rather than shows.
  if (info.phone) out = out.split("[phone number]").join(esc(info.phone));
  if (info.email) out = out.split("[privacy email address]").join(esc(info.email));
  if (!SCRIPT_FILLED_PAGES.has(file)) {
    out = out.replace(/<(p|li|details)\b[^>]*>(?:(?!<\/\1>)[\s\S])*?\[[A-Za-z0-9£$€][^\]<]{0,80}\](?:(?!<\/\1>)[\s\S])*?<\/\1>\s*/g, (block) => (/\[(?:Phone number|Email address)\]/.test(block) ? block : ""));
  }

  return out;
}
