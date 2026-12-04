import { availabilityList, bookRoomOptions, esc, type HotelPublicInfo } from "./personalize";
import { replaceSampleContent } from "./sample-content";

/**
 * Aurelia Grand is converted from a Tailwind site (design/storefront-templates/aurelia-grand), so its
 * markup is not the shared template markup the main personalizer reads. This does the same job for it:
 * the hotel's name, logo, contact details, rooms, rates, outlets and photos in place of the sample
 * hotel's, and the sample's own claims (amenities, reviews, policies, a made-up restaurant) left out.
 * The booking pages hold the shared booking markup inside <div class="xy-base">, so that part goes
 * through the shared helpers.
 *
 * Photos: the hotel's own where it has uploaded them (room photos, then gallery photos); where it has
 * none, the template's sample photo stays so the layout keeps its pictures.
 */

const SAMPLE = {
  brand: "Aurelia Grand",
  phone: "+234 800 555 0100",
  email: "reservations@aurelia-grand.example",
  address: "14 Marina Crescent, Victoria Island, Lagos",
  checkIn: "2:00 pm",
  checkOut: "12:00 noon",
  mapQuery: "Freedom%20Park%2C%20Lagos%20Island%2C%20Lagos",
};

/** Prices the way the template shows them: the currency's symbol (₦185,000), whole units. */
function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "NGN", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return String(Math.round(amount));
  }
}

const OUTLET_LABEL: Record<string, string> = { restaurant: "Restaurant", bar: "Bar", room_service: "Room service" };

const ARTICLE = /<article (?:data-ag-cat="[^"]*" )?class="group flex flex-col[^"]*">[\s\S]*?<\/article>/g;

function listWords(words: string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "14:00" → "2:00 pm", "12:00" → "12:00 noon", the way the template writes times. */
function timeText(time: string | null) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time ?? "");
  if (!m) return null;
  const h = Number(m[1]);
  if (h === 12 && m[2] === "00") return "12:00 noon";
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h >= 12 ? "pm" : "am"}`;
}

function fullAddress(info: HotelPublicInfo) {
  const parts = [info.address, info.city && !info.address?.includes(info.city) ? info.city : null, info.country && !info.address?.includes(info.country) ? info.country : null];
  return parts.filter(Boolean).join(", ") || null;
}

function shortPlace(info: HotelPublicInfo) {
  return info.city || info.address?.split(",").slice(0, 2).join(",").trim() || null;
}

const guestsWord = (n: number) => `${n} ${n === 1 ? "guest" : "guests"}`;

/** Swaps an <img>'s picture, keeping its classes and layout. */
function setImg(img: string, url: string, alt: string) {
  return img
    .replace(/src="[^"]*"/, `src="${esc(url)}"`)
    .replace(/alt="[^"]*"/, `alt="${esc(alt)}"`)
    .replace(/ (?:width|height)="\d+"/g, "");
}

function roomCard(card: string, room: HotelPublicInfo["rooms"][number], info: HotelPublicInfo) {
  const name = esc(room.name);
  const id = encodeURIComponent(room.id);
  let out = card.replace(/ data-ag-cat="[^"]*"/, "");
  out = out.replace(/room\.html\?room=[^"&]+/g, `room.html?room=${id}`).replace(/book\.html\?room=[^"&]+/g, `book.html?room=${id}`);
  const photo = info.photos.rooms[room.id]?.[0];
  out = out.replace(/<img [^>]*>/, (img) => (photo ? setImg(img, photo, room.name) : img.replace(/alt="[^"]*"/, `alt="${name}"`)));
  // The sample's ribbon ("Best value") and the size and bed the HMS does not hold.
  out = out.replace(/<p class="-mt-3 ml-5[^"]*">[^<]*<\/p>/, "");
  out = out.replace(/(<a class="hover:text-accentink" href="[^"]*">)[^<]*(<\/a>)/, `$1${name}$2`);
  out = out.replace(/(<ul class="mt-3 flex flex-wrap[^"]*">)(<li[\s\S]*?<\/li>)(<li[\s\S]*?<\/li>)(<li[\s\S]*?<\/li>)(<\/ul>)/, (_m, open, _size, guests: string, _bed, close) => `${open}${guests.replace(/Up to \d+/, `Up to ${room.maxOccupancy}`)}${close}`);
  out = out.replace(/(<p class="mt-3 line-clamp-2 text-sm text-muted">)[^<]*(<\/p>)/, `$1${esc(room.boardBasis)}. Sleeps up to ${guestsWord(room.maxOccupancy)}.$2`);
  out = room.baseRate > 0
    ? out.replace(/(<span class="font-heading text-3xl">)[^<]*(<\/span>)/, `$1${esc(money(room.baseRate, info.currency))}$2`)
    : out.replace(/<p><span class="font-heading text-3xl">[\s\S]*?<\/p>/, "<p></p>");
  out = out.replace(/(<span class="sr-only"> for )[^<]*(<\/span>)/, `$1${name}$2`).replace(/(<span class="sr-only"> )[^<]*(<\/span><\/a><\/div>)/, `$1${name}$2`);
  return out;
}

/** Every sample room card in the first card grid becomes the hotel's rooms, cycling through the sample cards for their pictures. */
function roomCards(html: string, info: HotelPublicInfo, limit: number, rooms = info.rooms) {
  const samples = html.match(ARTICLE);
  if (!samples || rooms.length === 0) return html;
  const cards = rooms.slice(0, limit).map((r, i) => roomCard(samples[i % samples.length], r, info)).join("");
  let done = false;
  return html.replace(ARTICLE, () => (done ? "" : ((done = true), cards)));
}

function hotelStory(info: HotelPublicInfo) {
  const place = shortPlace(info);
  const outlets = info.dining.filter((o) => o.type !== "room_service").map((o) => o.name);
  const totalRooms = info.rooms.reduce((n, r) => n + r.count, 0);
  return [
    `${info.name}${place ? ` is in ${place}` : ""}.`,
    totalRooms > 0 ? `We have ${totalRooms} ${totalRooms === 1 ? "room" : "rooms"} across ${info.rooms.length} room ${info.rooms.length === 1 ? "type" : "types"}.` : "",
    outlets.length > 0 ? `Guests can eat and drink at ${listWords(outlets)}.` : "",
    "Book direct and pay at the hotel.",
  ].filter(Boolean);
}

function figures(info: HotelPublicInfo) {
  const totalRooms = info.rooms.reduce((n, r) => n + r.count, 0);
  const priced = info.rooms.map((r) => r.baseRate).filter((n) => n > 0);
  return [
    totalRooms > 0 ? [String(totalRooms), "Rooms"] : null,
    info.rooms.length > 0 ? [String(info.rooms.length), info.rooms.length === 1 ? "Room type" : "Room types"] : null,
    priced.length > 0 ? [money(Math.min(...priced), info.currency), "Rooms from, a night"] : null,
  ].filter((f): f is string[] => Boolean(f));
}

/** The hotel's photos for the gallery: its gallery, else its room photos. */
function galleryPhotos(info: HotelPublicInfo) {
  if (info.photos.gallery.length > 0) return info.photos.gallery;
  return Object.values(info.photos.rooms).flat();
}

/* ------------------------------------------------------------------ */

function contactDetails(html: string, info: HotelPublicInfo) {
  let out = html;
  // WhatsApp: the HMS doesn't know whether the hotel's number takes WhatsApp, so those buttons go.
  out = out.replace(/<a href="https:\/\/wa\.me\/[^"]*"[^>]*>[\s\S]*?<\/a>/g, "");
  out = out.replace(/The fastest way to reach us is WhatsApp\. We also answer calls and email\./, "Call or email us and we'll help with anything you need.");

  if (info.phone) {
    const digits = info.phone.replace(/[^\d+]/g, "");
    out = out.replace(/href="tel:[^"]*"/g, `href="tel:${esc(digits)}"`).split(SAMPLE.phone).join(esc(info.phone));
  } else {
    out = out.replace(/<div><p class="eyebrow">Call<\/p>[\s\S]*?<\/div>/g, "");
    out = out.replace(/<p(?: class="[^"]*")?><a [^>]*href="tel:[^"]*"[^>]*>[^<]*<\/a><\/p>/g, "");
    out = out.replace(/<a [^>]*href="tel:[^"]*"[^>]*>[\s\S]*?<\/a>/g, "");
  }
  if (info.email) {
    out = out.replace(/href="mailto:[^"]*"/g, `href="mailto:${esc(info.email)}"`).split(SAMPLE.email).join(esc(info.email));
  } else {
    out = out.replace(/<div><p class="eyebrow">Email<\/p>[\s\S]*?<\/div>/g, "");
    out = out.replace(/<p(?: class="[^"]*")?><a [^>]*href="mailto:[^"]*"[^>]*>[^<]*<\/a><\/p>/g, "");
    out = out.replace(/<a [^>]*href="mailto:[^"]*"[^>]*>[\s\S]*?<\/a>/g, "");
    out = out.split(SAMPLE.email).join("");
  }

  const address = fullAddress(info);
  if (address) {
    const q = encodeURIComponent(address);
    out = out.split(SAMPLE.address).join(esc(address));
    out = out.split(`maps?q=${SAMPLE.mapQuery}`).join(`maps?q=${q}`).split(`destination=${SAMPLE.mapQuery}`).join(`destination=${q}`);
  } else {
    out = out.replace(/<div><p class="eyebrow">Address<\/p>[\s\S]*?<\/div>/g, "");
    out = out.replace(new RegExp(`<p(?: class="[^"]*")?>${SAMPLE.address}</p>`, "g"), "");
    out = out.replace(/<div class="relative aspect-\[4\/3\][^"]*"><iframe[\s\S]*?<\/iframe><\/div>/g, "");
    out = out.replace(/<a [^>]*href="https:\/\/www\.google\.com\/maps\/dir\/[^"]*"[^>]*>[\s\S]*?<\/a>/g, "");
  }

  const checkIn = timeText(info.checkInTime);
  const checkOut = timeText(info.checkOutTime);
  if (checkIn && checkOut) {
    out = out.split(SAMPLE.checkIn).join(checkIn).split(SAMPLE.checkOut).join(checkOut);
  } else {
    out = out.replace(/<div><p class="eyebrow">Hours<\/p>[\s\S]*?<\/div>/g, "");
    out = out.replace(/<p(?: class="[^"]*")?>Check-in [^<]* · Check-out [^<]*<\/p>/g, "");
    out = out.replace(/<div class="flex justify-between"><dt class="text-muted">Check-in \/ out<\/dt>[\s\S]*?<\/div>/g, "");
    out = out.replace(/ Check-in from 2:00 pm\./g, "");
  }
  return out;
}

function shell(html: string, info: HotelPublicInfo, file: string) {
  let out = html;
  const name = esc(info.name);

  // Analytics are the sample's; a hotel's site sets no analytics cookies, so there is nothing to ask.
  out = out.replace(/<div role="region" aria-label="Cookie notice"[\s\S]*?<\/button><\/div><\/div>/, "");
  // Links to the sample-only pages (facilities, experiences, offers).
  out = out.replace(/<li\b[^>]*>(?:(?!<\/?li\b)[\s\S])*?data-ag-sample(?:(?!<\/?li\b)[\s\S])*?<\/li>/g, "");
  out = out.replace(/<a [^>]*data-ag-sample[^>]*>[\s\S]*?<\/a>/g, "");
  // Footer: the sample's tagline and social accounts.
  out = out.replace(/<p class="mt-2 max-w-xs text-inversemuted">[^<]*<\/p>/, "");
  out = out.replace(/<ul class="mt-5 flex flex-wrap gap-4">[\s\S]*?<\/ul>/, "");

  out = contactDetails(out, info);

  // Name: the brand everywhere, and "Dining at Aurelia".
  out = out.split(SAMPLE.brand).join(name).replace(/(<em class="italic text-accentink">)Aurelia(<\/em>)/g, `$1${name}$2`);

  if (info.logoUrl) {
    const src = esc(info.logoUrl);
    out = out.replace(/(<a class="flex items-center gap-2 font-heading[^"]*" aria-label="[^"]*" href="index\.html">)/, `$1<img src="${src}" alt="" class="h-8 w-auto">`);
    out = out.replace(/<link rel="icon"[^>]*\/?>/, `<link rel="icon" href="${src}">`);
  }

  // Head: the hotel's name, not the sample's descriptions.
  if (file !== "room.html") {
    const description = `Book direct with ${name}: live rooms and prices, and nothing to pay online.`;
    out = out.replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*(")/g, `$1${description}$2`);
    out = out.replace(/<title>Dining at [^<|]*\|/, "<title>Dining |");
    out = file === "index.html" ? out.replace(/<title>[^<]*<\/title>/, `<title>${name}</title>`) : out.replace(/(<title>[^<|]*?)(?: in [^<|]*)? \| [^<]*(<\/title>)/, `$1 | ${name}$2`);
    const title = /<title>([^<]*)<\/title>/.exec(out)?.[1] ?? name;
    out = out.replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*(")/g, `$1${title}$2`);
  }
  return out;
}

/* ------------------------------------------------------------------ */

function homePage(html: string, info: HotelPublicInfo) {
  let out = html;
  const place = shortPlace(info);
  out = out.replace(/(<p class="mb-4 text-xs font-semibold uppercase[^"]*">)[^<]*(<\/p>)/, (_m, open, close) => (place ? `${open}${esc(place)}${close}` : ""));
  out = out.replace(/(<p class="mt-5 max-w-xl text-lg text-white\/90 sm:text-xl">)[^<]*(<\/p>)/, `$1${esc(hotelStory(info).slice(1).join(" "))}$2`);

  // Hero photo: the hotel's own (and then not the sample's video).
  if (info.photos.hero) {
    out = out.replace(/(<div class="absolute inset-0 " data-ag-hero>)<template data-ag-video>[\s\S]*?<\/template>(<img [^>]*>)/, (_m, open, img) => `${open}${setImg(img, info.photos.hero as string, info.name)}`);
  }

  // Availability bar: the hotel's rooms and how many they sleep.
  if (info.rooms.length > 0) {
    const most = Math.max(...info.rooms.map((r) => r.maxOccupancy), 1);
    out = out.replace(/(Guests<select name="adults"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${Array.from({ length: most }, (_v, i) => i + 1).map((n) => `<option value="${n}"${n === Math.min(2, most) ? " selected" : ""}>${guestsWord(n)}</option>`).join("")}${close}`);
    out = out.replace(/(Room type<select name="room"[^>]*><option value="" selected="">Any room<\/option>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${info.rooms.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("")}${close}`);
  }

  // The sample's selling points, amenities and reviews.
  out = out.replace(/<div><section aria-label="(?:Highlights|Amenities|Guest reviews)"[\s\S]*?<\/section><\/div>/g, "");

  // Our story: what the HMS knows.
  out = out.replace(/(<div class="mt-6 grid gap-4 text-lg text-muted">)[\s\S]*?(<\/div>)/, `$1${hotelStory(info).map((p) => `<p>${esc(p)}</p>`).join("")}$2`);
  const figs = figures(info);
  out = out.replace(/(<dl class="mt-8 grid grid-cols-2[^"]*">)[\s\S]*?(<\/dl>)/, (_m, open, close) => (figs.length ? `${open}${figs.map(([v, l]) => `<div><dt class="text-sm text-muted">${esc(l)}</dt><dd class="font-heading text-4xl text-accentink">${esc(v)}</dd></div>`).join("")}${close}` : ""));
  const storyPhoto = info.photos.gallery[0];
  if (storyPhoto) out = out.replace(/(<section aria-label="Our story"[\s\S]*?)(<img [^>]*>)/, (_m, before, img) => `${before}${setImg(img, storyPhoto, info.name)}`);

  // Rooms.
  out = out.replace(/(<section aria-label="Rooms and suites"[\s\S]*?<\/section>)/, (s) => (info.rooms.length ? roomCards(s, info, 3).replace(/All \d+ rooms/, `All ${info.rooms.length} ${info.rooms.length === 1 ? "room" : "rooms"}`) : ""));

  // Dining: the hotel's outlets, or no dining section.
  const outlets = info.dining.filter((o) => o.type !== "room_service");
  out = out.replace(/<div><section aria-label="Dining"[\s\S]*?<\/section><\/div>/, (s) => {
    if (outlets.length === 0) return "";
    const count = outlets.length === 1 ? "1 place to eat" : `${outlets.length} places to eat`;
    let section = s.replace(/(<p class="eyebrow mb-3">)[^<]*(<\/p>)/, `$1${count}$2`);
    section = section.replace(/(<p class="mt-6 text-lg text-inversemuted">)[^<]*(<\/p>)/, `$1${esc(`${listWords(outlets.map((o) => o.name))}${info.dining.some((o) => o.type === "room_service") ? ", with room service to your door" : ""}.`)}$2`);
    section = section.replace(/<p class="mt-4 text-inverseink">[^<]*<\/p>/, "");
    const photo = info.photos.gallery[1] ?? info.photos.gallery[0];
    if (photo) section = section.replace(/<img [^>]*>/, (img) => setImg(img, photo, info.name));
    return section;
  });

  // Gallery: the hotel's photos, or no gallery section.
  const shots = galleryPhotos(info);
  out = out.replace(/<div><section aria-label="Gallery"[\s\S]*?<\/section><\/div>/, (s) => {
    if (shots.length === 0) return "";
    const items = s.match(/<li class="">[\s\S]*?<\/li>/g) ?? [];
    const list = shots.slice(0, 6).map((url, i) => items[i % items.length].replace(/<img [^>]*>/, (img) => setImg(img, url, info.name))).join("");
    return s.replace(/(<ul class="mt-10 grid[^"]*">)[\s\S]*?(<\/ul>)/, `$1${list}$2`);
  });
  return out;
}

function roomsPage(html: string, info: HotelPublicInfo) {
  let out = html;
  const priced = info.rooms.map((r) => r.baseRate).filter((n) => n > 0);
  const from = priced.length ? `, from ${money(Math.min(...priced), info.currency)} a night` : "";
  out = out.replace(/(<p class="mt-5 max-w-2xl text-lg text-inversemuted">)[^<]*(<\/p>)/, `$1${esc(`${info.rooms.length} room ${info.rooms.length === 1 ? "type" : "types"}${from}. Book direct and pay at the hotel.`)}$2`);
  // Room categories aren't in the HMS: no filter.
  out = out.replace(/<div role="group" aria-label="Filter rooms by type"[\s\S]*?<\/div>/, "");
  out = out.replace(/<p class="sr-only" role="status">[^<]*<\/p>/, "");
  return roomCards(out, info, info.rooms.length);
}

function roomPage(html: string, info: HotelPublicInfo, roomId: string | null) {
  // The other sample rooms (for the template preview's ?room= switch) aren't needed here.
  let out = html.replace(/<template data-ag-room="[\s\S]*?<\/template>/g, "").replace(/<script data-ag-room-swap>[\s\S]*?<\/script>/, "");
  const room = info.rooms.find((r) => r.id === roomId) ?? info.rooms[0];
  if (!room) return out;
  const name = esc(room.name);
  const guests = guestsWord(room.maxOccupancy);

  out = out.replace(/<title>[^<]*<\/title>/, `<title>${name} | {HOTEL}</title>`);
  const description = `${name} at {HOTEL}: ${esc(room.boardBasis)}, for up to ${guests}. Book direct.`;
  out = out.replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*(")/g, `$1${description}$2`);
  out = out.replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*(")/g, `$1${name} | {HOTEL}$2`);
  out = out.replace(/(<span aria-hidden="true">\/<\/span> )[^<]*(<\/nav>)/, `$1${name}$2`);

  // Pictures: this room's own photos; with none, the sample's stay.
  const shots = info.photos.rooms[room.id] ?? [];
  out = out.replace(/(<section class="pt-28 sm:pt-32">[\s\S]*?<\/section>)/, (s) => s.replace(/alt="[^"]*"/g, `alt="${name}"`));
  if (shots.length > 0) {
    out = out.replace(/(<div class="grid gap-3 md:grid-cols-\[2fr_1fr\]">)(<div class="relative overflow-hidden rounded-3xl"[^>]*>)(<img [^>]*>)(<\/div>)(<div class="grid grid-cols-2 gap-3 md:grid-cols-1">[\s\S]*?<\/div><\/div>)/, (_m, grid: string, frame, img, close, side: string) => {
      const main = `${frame}${setImg(img, shots[0], room.name)}${close}`;
      if (shots.length === 1) return `<div class="grid gap-3">${main}`;
      const sideImgs = shots.slice(1, 3).map((url) => side.replace(/^<div class="grid[^"]*">/, "").replace(/<\/div>$/, "").replace(/<img [^>]*>/, (i) => setImg(i, url, room.name))).join("");
      return `${grid}${main}<div class="grid grid-cols-2 gap-3 md:grid-cols-1">${sideImgs}</div>`;
    });
  }

  out = out.replace(/<p class="mb-3 w-fit rounded-full bg-accent[^"]*">[^<]*<\/p>/, "");
  out = out.replace(/(<h1 class="text-5xl sm:text-6xl">)[^<]*(<\/h1>)/, `$1${name}$2`);
  out = out.replace(/(<h1 class="text-5xl sm:text-6xl">[^<]*<\/h1><p class="mt-6 text-lg text-muted">)[^<]*(<\/p>)/, `$1${esc(room.boardBasis)}. Sleeps up to ${guests}.$2`);
  // What the HMS doesn't hold (amenities, size, bed) isn't claimed.
  out = out.replace(/<h2 class="mt-10 text-3xl">In this room<\/h2><ul[\s\S]*?<\/ul>/, "");
  out = out.replace(/<div class="flex items-center justify-between gap-3"><dt[^>]*>(?:(?!<\/div>)[\s\S])*?(?:Size|Bed)<\/dt>[\s\S]*?<\/div>/g, "");
  out = out.replace(/(<dt[^>]*>(?:(?!<\/dt>)[\s\S])*?Sleeps<\/dt><dd class="font-semibold">)[^<]*(<\/dd>)/, `$1Up to ${room.maxOccupancy}$2`);
  out = room.baseRate > 0
    ? out.replace(/(<aside aria-label="Booking"[^>]*><p><span class="font-heading text-5xl">)[^<]*(<\/span>)/, `$1${esc(money(room.baseRate, info.currency))}$2`)
    : out.replace(/(<aside aria-label="Booking"[^>]*>)<p><span class="font-heading text-5xl">[\s\S]*?<\/p>/, "$1");
  out = out.replace(/book\.html\?room=[^"&]+/g, `book.html?room=${encodeURIComponent(room.id)}`);

  // Other rooms: the hotel's other room types.
  const others = info.rooms.filter((r) => r.id !== room.id);
  if (others.length === 0) return out.replace(/<section class="py-16 sm:py-24 bg-surface "><div class="container-x"><div class=""><h2[^>]*><span>Other <\/span>[\s\S]*?<\/section>/, "");
  return roomCards(out, info, 3, others);
}

function diningPage(html: string, info: HotelPublicInfo) {
  let out = html;
  const outlets = info.dining.filter((o) => o.type !== "room_service" || o.categories.length > 0);
  out = out.replace(/(<section class="on-dark[^"]*"><div class="container-x">[\s\S]*?<p class="mt-5 max-w-2xl text-lg text-inversemuted">)[^<]*(<\/p>)/, `$1${esc(outlets.length ? `${listWords(outlets.map((o) => o.name))}. Prices are per item.` : `Ask at reception about food and drink at ${info.name}.`)}$2`);
  const venues = out.match(/<section id="[^"]*" aria-label="[^"]*" class="py-16[\s\S]*?<\/section>/g) ?? [];
  const pattern = venues[0];
  if (!pattern) return out;
  const built = outlets.map((o, i) => {
    let v = pattern.replace(/<section id="[^"]*" aria-label="[^"]*" class="py-16 sm:py-24 [^"]*"/, `<section aria-label="${esc(o.name)}" class="py-16 sm:py-24 ${i % 2 ? "bg-surface " : " "}"`);
    v = v.replace(/(<p class="eyebrow mb-2">)[^<]*(<\/p>)/, `$1${esc(OUTLET_LABEL[o.type] ?? "Dining")}$2`);
    v = v.replace(/(<h2 class="text-4xl sm:text-5xl">)[^<]*(<\/h2>)/, `$1${esc(o.name)}$2`);
    const kinds = o.categories.map((c) => c.name).slice(0, 4);
    v = v.replace(/(<p class="mt-4 text-lg text-muted">)[^<]*(<\/p>)/, `$1${esc(kinds.length ? `${listWords(kinds)}${o.categories.length > 4 ? " and more" : ""}.` : "Ask at reception for today's menu.")}$2`);
    // Opening hours aren't in the HMS, and tables aren't booked online.
    v = v.replace(/<dl class="mt-6 grid gap-2 border-t[\s\S]*?<\/dl>/, "").replace(/<a [^>]*>Reserve a table<\/a>/, "");
    const photo = info.photos.gallery[i];
    if (photo) v = v.replace(/<img [^>]*>/, (img) => setImg(img, photo, o.name));
    else v = v.replace(/alt="[^"]*"/, 'alt=""');
    const menu = o.categories
      .map((c) => `<div><h3 class="border-b border-line pb-2 text-3xl">${esc(c.name)}</h3><ul class="mt-4 grid gap-4">${c.items.map((it) => `<li><p class="flex items-baseline justify-between gap-4 font-semibold"><span>${esc(it.name)}</span>${it.price > 0 ? `<span>${esc(money(it.price, info.currency))}</span>` : ""}</p></li>`).join("")}</ul></div>`)
      .join("");
    return v.replace(/<div class="mt-14 grid gap-10 md:grid-cols-2">[\s\S]*<\/div><\/div><\/section>$/, menu ? `<div class="mt-14 grid gap-10 md:grid-cols-2">${menu}</div></div></section>` : "</div></section>");
  });
  let done = false;
  return out.replace(/<section id="[^"]*" aria-label="[^"]*" class="py-16[\s\S]*?<\/section>/g, () => (done ? "" : ((done = true), built.join(""))));
}

function galleryPage(html: string, info: HotelPublicInfo) {
  let out = html.replace(/<div role="group" aria-label="Filter photos"[\s\S]*?<\/div>/, "");
  const shots = galleryPhotos(info);
  const items = out.match(/<li class="[^"]*" data-ag-cat="[^"]*">[\s\S]*?<\/li>/g) ?? [];
  const first = items[0];
  if (shots.length === 0 || !first) {
    return out.replace(/<ul class="grid gap-3[^"]*" data-ag-gallery>[\s\S]*?<\/ul>/, `<p class="text-lg text-muted">Photos of ${esc(info.name)} are coming soon.</p>`);
  }
  const n = shots.length;
  const cols = n === 1 ? "grid-cols-1 max-w-3xl mx-auto" : n === 2 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2 lg:grid-cols-3";
  const list = shots
    .map((url, i) =>
      first
        .replace(/<li class="[^"]*" data-ag-cat="[^"]*">/, `<li class="${n >= 3 && i % 5 === 0 ? "lg:row-span-1" : ""}" data-ag-cat="">`)
        .replace(/aspect-ratio:[^"]*"/, `aspect-ratio:${n <= 2 ? "4 / 3" : i % 4 === 0 ? "4 / 5" : "1 / 1"}"`)
        .replace(/<img [^>]*>/, (img) => setImg(img, url, `${info.name} photo ${i + 1}`))
        .replace(/(<span class="sr-only">Enlarge: )[^<]*(<\/span>)/, `$1${esc(info.name)} photo ${i + 1}$2`),
    )
    .join("");
  return out.replace(/<ul class="grid gap-3[^"]*" data-ag-gallery>[\s\S]*?<\/ul>/, `<ul class="grid gap-3 ${cols}" data-ag-gallery>${list}</ul>`);
}

function aboutPage(html: string, info: HotelPublicInfo) {
  let out = html.replace(/(<div class="grid gap-4 text-lg text-muted">)[\s\S]*?(<\/div>)/, `$1${hotelStory(info).map((p) => `<p>${esc(p)}</p>`).join("")}$2`);
  out = out.replace(/<ul class="mt-12 flex flex-wrap gap-3" aria-label="Our values">[\s\S]*?<\/ul>/, "");
  // "Our mission" and "Our promise" are the sample hotel's words.
  out = out.replace(/<section class="py-16 sm:py-24 bg-surface "><div class="container-x"><div class="grid gap-10 md:grid-cols-2">[\s\S]*?<\/section>/, "");
  const photo = info.photos.hero ?? info.photos.gallery[0];
  if (photo) out = out.replace(/(<div class="relative overflow-hidden rounded-3xl" style="aspect-ratio:4 \/ 3">)(<img [^>]*>)/, (_m, open, img) => `${open}${setImg(img, photo, info.name)}`);
  return out;
}

function contactPage(html: string) {
  // The sample hotel's FAQs and policies; the booking terms page holds the hotel's own.
  return html.replace(/<section aria-label="(?:FAQs|Policies)"[\s\S]*?<\/section>/g, "");
}

/** The booking pages' shared markup goes through the shared helpers. */
function bookingPart(html: string, info: HotelPublicInfo, file: string) {
  const start = html.indexOf('<div class="xy-base">');
  const end = html.lastIndexOf("</div></main>");
  if (start < 0 || end < start) return html;
  let part = html.slice(start, end);
  if (file === "availability.html" && info.rooms.length > 0) part = availabilityList(part, info);
  if (file === "book.html") {
    part = bookRoomOptions(part, info);
    const hero = info.photos.hero ?? galleryPhotos(info)[0];
    if (hero) part = part.replace(/(<div class="media summary__media" aria-hidden="true">)<img [^>]*>/, `$1<img src="${esc(hero)}" alt="" loading="lazy" decoding="async">`);
  }
  const checkIn = timeText(info.checkInTime);
  const checkOut = timeText(info.checkOutTime);
  if (checkIn) part = part.replace(/(<p class="hint" id="bk-in-hint">)[^<]*(<\/p>)/, `$1From ${checkIn}$2`);
  if (checkOut) part = part.replace(/(<p class="hint" id="bk-out-hint">)[^<]*(<\/p>)/, `$1By ${checkOut}$2`);
  part = part.replace(/<p>Check-in from [^<]*<br>Check-out by [^<]*<\/p>/, checkIn && checkOut ? `<p>Check-in from ${checkIn}<br>Check-out by ${checkOut}</p>` : "<p>We'll confirm check-in and check-out times in our email.</p>");
  part = part.replace(/<a class="btn btn--outline" href="experiences\.html">[^<]*<\/a>/, "");
  if (!info.phone) part = part.replace(/ or call us on \+234 800 555 0100\./, ".");
  part = replaceSampleContent(part, info, file);
  return `${html.slice(0, start)}${part}${html.slice(end)}`;
}

export function personalizeAureliaPage(html: string, info: HotelPublicInfo, file: string, roomId: string | null): string {
  let out = html;
  if (file === "index.html") out = homePage(out, info);
  else if (file === "rooms.html") out = roomsPage(out, info);
  else if (file === "room.html") out = roomPage(out, info, roomId);
  else if (file === "dining.html") out = diningPage(out, info);
  else if (file === "gallery.html") out = galleryPage(out, info);
  else if (file === "about.html") out = aboutPage(out, info);
  else if (file === "contact.html") out = contactPage(out);
  else if (["availability.html", "book.html", "booking-confirmation.html", "manage-booking.html"].includes(file)) out = bookingPart(out, info, file);
  out = shell(out, info, file);
  return out.split("{HOTEL}").join(esc(info.name));
}
