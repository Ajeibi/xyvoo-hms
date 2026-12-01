/**
 * In-room ordering, guest side (docs/HMS_ROOM_SERVICE_PLAN.md, RS-3 to RS-5). Shared by the
 * ordering page and /api/public/room-orders. Client-safe: no server imports.
 */

export const ROOM_ORDERS_ENDPOINT = "/api/public/room-orders";
export const ROOM_ORDERS_SESSION_ENDPOINT = "/api/public/room-orders/session";

/**
 * Where a guest's way in points, on the hotel's own address (e.g. https://grand.getxyvoo.com):
 * the room's QR card (`ensureRoomKey` → publicCode) and the "My stay" link (`issueStayPin` → linkToken).
 * The pages are src/app/order/[slug]/r/[code] and src/app/order/[slug]/stay/[token].
 */
export function roomQrUrl(siteUrl: string, publicCode: string): string {
  return `${siteUrl.replace(/\/$/, "")}/order/r/${encodeURIComponent(publicCode)}`;
}
export function myStayUrl(siteUrl: string, linkToken: string): string {
  return `${siteUrl.replace(/\/$/, "")}/order/stay/${encodeURIComponent(linkToken)}`;
}

/** "My orders" checks for news this often while the page is open. */
export const GUEST_ORDERS_POLL_MS = 20_000;

export const GUEST_ORDER_NOTE_MAX = 300;
export const GUEST_LINE_NOTE_MAX = 200;
export const GUEST_LINE_QTY_MAX = 20;
export const GUEST_ORDER_LINES_MAX = 30;

/** Put in front of the browser's reference, so a guest order can never clash with a till's ticket. */
export const GUEST_CLIENT_REF_PREFIX = "rs-";

/** The name of the order line that carries the hotel's delivery fee (it has no menu item). */
export const DELIVERY_FEE_LINE_NAME = "Room service delivery";

export type GuestPayment = "room" | "on_delivery";

export type GuestChoiceGroup = {
  id: string;
  name: string;
  min: number;
  max: number | null;
  options: { id: string; name: string; priceDelta: number }[];
};

export type GuestMenuItem = {
  id: string;
  name: string;
  description: string | null;
  /** Price now, with any price rule running (happy hour). The server prices the order again. */
  price: number;
  /** The menu price when a rule changed it, else null. */
  listPrice: number | null;
  choices: GuestChoiceGroup[];
};

export type GuestMenuCategory = { id: string; name: string; items: GuestMenuItem[] };

export type GuestOrderStage = "received" | "accepted" | "preparing" | "on_its_way" | "delivered" | "declined";

export const GUEST_ORDER_STEPS: { stage: Exclude<GuestOrderStage, "declined">; label: string }[] = [
  { stage: "received", label: "Received" },
  { stage: "accepted", label: "Accepted" },
  { stage: "preparing", label: "Being prepared" },
  { stage: "on_its_way", label: "On its way" },
  { stage: "delivered", label: "Delivered" },
];

export type GuestOrderLine = { name: string; quantity: number; choices: string[]; notes: string | null };

export type GuestOrderView = {
  id: string;
  number: string;
  placedAt: string;
  stage: GuestOrderStage;
  /** Shown as "Declined: <reason>". */
  declinedReason: string | null;
  lines: GuestOrderLine[];
  deliveryFee: number;
  total: number;
  payment: GuestPayment | null;
  notes: string | null;
};

export type RoomChargeOption = {
  /** Charge to room may be offered for this stay at all. */
  allowed: boolean;
  /** Why not, in a short sentence for the guest. */
  reason: string | null;
  /** How much more may go on the room before it passes its limit; null = no limit. */
  headroom: number | null;
};

export type GuestOrderingContext = {
  hotel: { name: string; logoUrl: string | null; currency: string };
  room: { code: string; guestFirstName: string | null };
  outletName: string | null;
  /** Ordering is switched on, has an outlet and is within its hours. */
  open: boolean;
  closedReason: string | null;
  /** "07:00 to 23:00", or null when always open. */
  hours: string | null;
  categories: GuestMenuCategory[];
  maxOrderAmount: number | null;
  deliveryFee: number | null;
  /** Service charge and taxes the order adds on top of the menu prices. */
  billRates: { service_charge_percent: number; levy_percent: number; vat_percent: number; prices_include_tax: boolean };
  needsStaffAccept: boolean;
  roomCharge: RoomChargeOption;
  orders: GuestOrderView[];
};

export const ROOM_CHARGE_REASONS = {
  hotelOff: "This hotel takes payment on delivery for orders from rooms.",
  cashOnly: "Your stay is set up to pay as you go, so please pay on delivery.",
  overLimit: "This order would take your room bill past its limit, so please pay on delivery.",
} as const;

/** Is "Charge to my room" on offer for a basket of this total? */
export function roomChargeFor(option: RoomChargeOption, total: number): { offered: boolean; reason: string | null } {
  if (!option.allowed) return { offered: false, reason: option.reason };
  if (option.headroom != null && total > option.headroom + 0.005) return { offered: false, reason: ROOM_CHARGE_REASONS.overLimit };
  return { offered: true, reason: null };
}

type StageInput = {
  status: string;
  sent_to_kitchen_at: string | null;
  kitchen_ready_at: string | null;
  served_at: string | null;
  guest_accepted_at: string | null;
  guest_rejected_reason: string | null;
  /** Kitchen status of each line the guest ordered (the delivery fee line left out). */
  itemStatuses: string[];
};

/**
 * Where the order is, in the guest's words. From the order's `status`, its lines' `kitchen_status`
 * and `served_at`: Received → Accepted → Being prepared → On its way → Delivered, or Declined.
 */
export function guestOrderStage(o: StageInput): GuestOrderStage {
  if (o.status === "voided") return "declined";
  if (o.served_at || o.status === "closed") return "delivered";
  const live = o.itemStatuses.filter((s) => s !== "voided");
  if (live.length > 0 && live.every((s) => s === "served")) return "delivered";
  if (o.status === "ready" || o.kitchen_ready_at || (live.length > 0 && live.every((s) => s === "ready" || s === "served"))) return "on_its_way";
  if (live.some((s) => s === "preparing" || s === "ready" || s === "served")) return "preparing";
  if (o.guest_accepted_at || o.sent_to_kitchen_at || o.status === "sent_to_kitchen") return "accepted";
  return "received";
}

export function declinedText(reason: string | null): string {
  const r = reason?.trim();
  return r ? `Declined: ${r}` : "Declined by the hotel";
}

/** "07:00" + "23:00" → "07:00 to 23:00". */
export function hoursText(open: string | null, close: string | null): string | null {
  return open && close && open !== close ? `${open} to ${close}` : null;
}
