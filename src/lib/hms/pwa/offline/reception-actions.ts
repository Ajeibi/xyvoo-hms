import { CHECKIN_FIELDS, type CheckInField } from "@/lib/hms/checkin-rules-shared";
import type { CheckInPayment, OfflineCheckInDue } from "@/lib/hms/checkin-payment-shared";
import { newClientRef, type EnqueueInput, type OutboxItem, type OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Reception offline (plan sections 7 and 8). Read-only saved copy plus request logging.
 * Pure and browser-free, so the same shapes are used by the desk panel and tested in Node.
 *
 * What the saved copy holds, and nothing more: guest name, room, dates, phone, balance owed as of the saved time.
 * It never holds ID numbers, email, date of birth, payment methods or folio lines.
 * Queued since OF-6: payments (cash or card machine) with a receipt number from this device's own series.
 * Queued since OF-7: check-in, check-out and room assignment. The server settles clashes when they sync (a room
 * taken first leaves the booking without a room and suggests free ones; a check-out stands and anything owed after
 * it goes to Needs attention). Never queued: refunds.
 */

export const RC_APP = "reception";
export const RC_SNAPSHOT = "reception:desk";
/** The saved copy lives this long on the device (ms). Balances go stale, so it is short. */
export const RC_SNAPSHOT_TTL_MS = 12 * 3_600_000;
/** Matches RC_MAX_ACTION_AGE_HOURS on the server. */
export const RC_MAX_AGE_HOURS = 12;
/** How often the open app refreshes the saved copy while online (ms). */
export const RC_REFRESH_MS = 10 * 60_000;

export const RC_KINDS = {
  request: "rc-guest-request",
  guestNote: "rc-guest-note",
  roomNote: "rc-room-note",
} as const;

/** One stay in the saved copy. No ID numbers, email, birth date or payment details. */
export type ReceptionStay = {
  reservationId: string;
  guestId: string | null;
  confirmationCode: string;
  guestName: string;
  phone: string;
  roomCode: string | null;
  roomType: string | null;
  arrivalAt: string;
  departureAt: string;
  status: "confirmed" | "checked_in";
  isVip: boolean;
  /** What the guest owed when the copy was saved. null when nothing is billed yet. Read-only, never live. */
  balanceOwed: number | null;
  /** Arrivals only: which details the hotel's check-in rules need that the booking lacks. Names only, never values. */
  missingDetails?: CheckInField[];
  /** Arrivals only (CP-5): what the hotel asks for before check-in, as of the saved time. Amounts only. */
  checkInDue?: OfflineCheckInDue;
};

export type ReceptionRoom = {
  id: string;
  code: string;
  floor: number;
  typeName: string;
  /** Plain label as of the saved time: In-house, Reserved, Ready, Dirty, Out of service... */
  status: string;
  occupant: string | null;
};

export type ReceptionSnapshot = {
  slug: string;
  generatedAt: string;
  currency: string;
  arrivals: ReceptionStay[];
  departures: ReceptionStay[];
  inHouse: ReceptionStay[];
  rooms: ReceptionRoom[];
};

export type ReceptionBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

export const RC_REQUEST_DEPARTMENTS: { value: string; label: string }[] = [
  { value: "front_desk", label: "Front desk" },
  { value: "housekeeping", label: "Housekeeping" },
  { value: "maintenance", label: "Maintenance" },
  { value: "laundry", label: "Laundry" },
  { value: "concierge", label: "Concierge" },
  { value: "food_beverage", label: "Food & beverage" },
  { value: "security", label: "Security" },
];

const base = { maxAgeHours: RC_MAX_AGE_HOURS };

/** Requests and notes on one record replay in the order they were made. */
export const rcStayKey = (reservationId: string) => `rc-stay:${reservationId}`;
export const rcGuestKey = (guestId: string) => `rc-guest:${guestId}`;
export const rcRoomKey = (roomId: string) => `rc-room:${roomId}`;

export function requestAction(
  stay: Pick<ReceptionStay, "reservationId" | "guestName" | "roomCode">,
  input: { department: string; requestType: string; details?: string; priority?: string },
  clientRef = newClientRef(),
): ReceptionBuilt {
  const housekeeping = input.department === "housekeeping";
  return {
    ...base,
    clientRef,
    kind: RC_KINDS.request,
    recordKey: rcStayKey(stay.reservationId),
    endpoint: "/api/hotel/frontdesk/guest-requests",
    payload: {
      reservationId: stay.reservationId,
      department: input.department,
      // The category matches the team asked, which is what the guest services list groups by.
      serviceCategory: input.department === "front_desk" ? "concierge" : input.department,
      requestType: input.requestType.trim(),
      details: input.details?.trim() || undefined,
      priority: input.priority || undefined,
    },
    label: `${housekeeping ? "Housekeeping request" : "Guest request"}${stay.roomCode ? `, room ${stay.roomCode}` : ""}: ${input.requestType.trim().slice(0, 40)}`,
  };
}

export function guestNoteAction(guestId: string, guestName: string, note: string, clientRef = newClientRef()): ReceptionBuilt {
  return {
    ...base,
    clientRef,
    kind: RC_KINDS.guestNote,
    recordKey: rcGuestKey(guestId),
    endpoint: `/api/hotel/guests/${guestId}/notes`,
    payload: { note: note.trim() },
    label: `Note on ${guestName}: ${note.trim().slice(0, 40)}`,
  };
}

export function roomNoteAction(roomId: string, roomCode: string, body: string, clientRef = newClientRef()): ReceptionBuilt {
  return {
    ...base,
    clientRef,
    kind: RC_KINDS.roomNote,
    recordKey: rcRoomKey(roomId),
    endpoint: `/api/hotel/frontdesk/rooms/${roomId}/notes`,
    payload: { body: body.trim() },
    label: `Note on room ${roomCode}: ${body.trim().slice(0, 40)}`,
  };
}

export const RC_PAYMENT_KIND = "folio-payment";
/** Money taken offline is accepted by the server for this long (the cash-up must see it). */
export const RC_PAYMENT_MAX_AGE_HOURS = 72;

/**
 * A payment taken with no connection (OF-6). It goes to the same endpoint as the folio screen, under its own
 * reference, so a resend is recorded once. The receipt number the device printed travels with it.
 */
export function paymentAction(
  stay: Pick<ReceptionStay, "reservationId" | "guestName" | "roomCode">,
  input: { amount: number; method: "cash" | "pos"; reference?: string; deviceReceiptNo: string | null; deviceId: string | null },
  clientRef = newClientRef(),
): ReceptionBuilt {
  return {
    maxAgeHours: RC_PAYMENT_MAX_AGE_HOURS,
    clientRef,
    kind: RC_PAYMENT_KIND,
    recordKey: rcStayKey(stay.reservationId),
    endpoint: "/api/hotel/folio/payments",
    payload: {
      reservationId: stay.reservationId,
      amount: Math.round(input.amount * 100) / 100,
      method: input.method,
      reference: input.reference?.trim() || undefined,
      deviceReceiptNo: input.deviceReceiptNo ?? undefined,
      deviceId: input.deviceId ?? undefined,
    },
    label: `Payment ${input.amount.toFixed(2)} (${input.method === "cash" ? "cash" : "card machine"})${stay.roomCode ? `, room ${stay.roomCode}` : ""}, ${stay.guestName}${input.deviceReceiptNo ? `, receipt ${input.deviceReceiptNo}` : ""}`,
  };
}

/** Payments taken on this device for a stay that have not reached the server yet. */
export function pendingPaymentTotal(items: Pick<OutboxItem, "kind" | "state" | "recordKey" | "payload">[], reservationId: string): number {
  const key = rcStayKey(reservationId);
  return items
    .filter((i) => i.kind === RC_PAYMENT_KIND && i.recordKey === key && i.state !== "synced")
    .reduce((t, i) => t + (Number((i.payload as { amount?: unknown }).amount) || 0), 0);
}

/* ---------- Check-in, check-out and rooms (OF-7) ---------- */

export const RC_STAY_KINDS = {
  checkIn: "rc-check-in",
  checkOut: "rc-check-out",
  assignRoom: "rc-assign-room",
} as const;
/** Match CHECK_IN_MAX_AGE_HOURS, CHECK_OUT_MAX_AGE_HOURS and ASSIGN_MAX_AGE_HOURS on the server. */
export const RC_CHECK_IN_MAX_AGE_HOURS = 24;
export const RC_CHECK_OUT_MAX_AGE_HOURS = 72;
export const RC_ASSIGN_MAX_AGE_HOURS = 24;

/** Overlay list the arrivals screen reads, keyed by reservation id (offline plan OF-7). */
export const RC_ARRIVALS = "rc-arrivals";
const STAY_CLOSED = ["checked_out", "cancelled", "no_show"] as const;
/** A check-in or room picked on this device shows on the arrivals row at once, marked "Not synced yet". */
export function arrivalOverlay(reservationId: string, patch: Record<string, unknown>): OverlayOp[] {
  return [{ collection: RC_ARRIVALS, key: reservationId, op: "patch", patch, unless: { field: "status", values: STAY_CLOSED } }];
}

type StayRef = Pick<ReceptionStay, "reservationId" | "guestName" | "roomCode">;

/** Money taken at check-in on this device, or why the guest went in without it (CP-5). Never a PIN. */
export type CheckInPaymentInput = { checkInPayment?: CheckInPayment; overrideReason?: string; overridePayment?: boolean };

export function checkInAction(
  stay: StayRef,
  room: Pick<ReceptionRoom, "id" | "code"> | null,
  clientRef = newClientRef(),
  payment: CheckInPaymentInput = {},
): ReceptionBuilt {
  return {
    maxAgeHours: RC_CHECK_IN_MAX_AGE_HOURS,
    clientRef,
    kind: RC_STAY_KINDS.checkIn,
    recordKey: rcStayKey(stay.reservationId),
    endpoint: `/api/hotel/frontdesk/arrivals/${stay.reservationId}/check-in`,
    payload: {
      ...(room ? { roomUnitId: room.id } : {}),
      ...(payment.checkInPayment ? { checkInPayment: payment.checkInPayment } : {}),
      ...(payment.overrideReason ? { overrideReason: payment.overrideReason } : {}),
      ...(payment.overridePayment ? { overridePayment: true } : {}),
    },
    label: `Check-in: ${stay.guestName}${room ? `, room ${room.code}` : stay.roomCode ? `, room ${stay.roomCode}` : ""}`,
  };
}

export function checkOutAction(stay: StayRef, localBalance: number | null, clientRef = newClientRef()): ReceptionBuilt {
  return {
    maxAgeHours: RC_CHECK_OUT_MAX_AGE_HOURS,
    clientRef,
    kind: RC_STAY_KINDS.checkOut,
    recordKey: rcStayKey(stay.reservationId),
    endpoint: "/api/hotel/frontdesk/checkout",
    payload: { reservationId: stay.reservationId, ...(localBalance != null ? { localBalance: Math.round(localBalance * 100) / 100 } : {}) },
    label: `Check-out: ${stay.guestName}${stay.roomCode ? `, room ${stay.roomCode}` : ""}`,
  };
}

export function assignRoomAction(stay: StayRef, room: Pick<ReceptionRoom, "id" | "code">, clientRef = newClientRef()): ReceptionBuilt {
  return {
    maxAgeHours: RC_ASSIGN_MAX_AGE_HOURS,
    clientRef,
    kind: RC_STAY_KINDS.assignRoom,
    recordKey: rcStayKey(stay.reservationId),
    endpoint: `/api/hotel/frontdesk/arrivals/${stay.reservationId}/assign-room`,
    payload: { roomUnitId: room.id },
    label: `${stay.roomCode ? "Move" : "Room"}: ${stay.guestName} to room ${room.code}`,
  };
}

type Pending = Pick<OutboxItem, "kind" | "state" | "recordKey" | "payload">;
const open = (i: Pending) => i.state !== "synced";

/** What this device has done to a stay and not sent yet: checked in, checked out, or the room it was given. */
export function pendingStayChange(items: Pending[], reservationId: string): { checkedIn: boolean; checkedOut: boolean; roomId: string | null } {
  const key = rcStayKey(reservationId);
  const mine = items.filter((i) => open(i) && i.recordKey === key);
  let roomId: string | null = null;
  for (const i of mine) {
    const r = (i.payload as { roomUnitId?: unknown }).roomUnitId;
    if ((i.kind === RC_STAY_KINDS.checkIn || i.kind === RC_STAY_KINDS.assignRoom) && typeof r === "string") roomId = r;
  }
  return {
    checkedIn: mine.some((i) => i.kind === RC_STAY_KINDS.checkIn),
    checkedOut: mine.some((i) => i.kind === RC_STAY_KINDS.checkOut),
    roomId,
  };
}

/** Rooms given to a guest on this device and not sent yet, so they are not offered twice. */
export function roomsTakenOnDevice(items: Pending[], exceptReservationId?: string): Set<string> {
  const skip = exceptReservationId ? rcStayKey(exceptReservationId) : null;
  const ids = new Set<string>();
  for (const i of items) {
    if (!open(i) || i.recordKey === skip) continue;
    if (i.kind !== RC_STAY_KINDS.checkIn && i.kind !== RC_STAY_KINDS.assignRoom) continue;
    const r = (i.payload as { roomUnitId?: unknown }).roomUnitId;
    if (typeof r === "string") ids.add(r);
  }
  return ids;
}

const NOT_FREE = /in-house|in house|occupied|out of|blocked|reserved/i;

/**
 * Rooms that looked free in the saved copy, of the guest's room type, minus any this device has handed out since.
 * Only a guess as of the saved time: another desk may have taken one, and the server settles that when it syncs.
 */
export function freeRoomsAsOf(snapshot: Pick<ReceptionSnapshot, "rooms">, stay: Pick<ReceptionStay, "reservationId" | "roomType">, items: Pending[]): ReceptionRoom[] {
  const taken = roomsTakenOnDevice(items, stay.reservationId);
  return snapshot.rooms
    .filter((r) => !taken.has(r.id) && !r.occupant && !NOT_FREE.test(r.status) && (!stay.roomType || r.typeName === stay.roomType))
    .sort((a, b) => Number(/dirty/i.test(a.status)) - Number(/dirty/i.test(b.status)) || a.code.localeCompare(b.code, undefined, { numeric: true }));
}

/**
 * What stays online only, and why. Shown as disabled buttons with the reason, so the front desk is never
 * left guessing why something will not work.
 */
export const ONLINE_ONLY_ACTIONS: { id: string; label: string; reason: string }[] = [
  { id: "refunds", label: "Refunds", reason: "Needs a connection. Money only goes back against the live bill." },
];

export const OFFLINE_LOCK_MESSAGE =
  "No connection. Refunds need a connection, so they are switched off. Use the Offline desk to look guests up, check guests in and out, give rooms, take payments and log requests. They sync when the connection is back.";

/* ---------- Lookups on the saved copy ---------- */

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const digits = (s: string) => s.replace(/\D+/g, "");

/** A stay matches when the text is in the guest's name, room, phone or confirmation code. Empty text matches all. */
export function stayMatches(stay: ReceptionStay, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  const hay = norm(`${stay.guestName} ${stay.roomCode ?? ""} ${stay.confirmationCode}`);
  if (hay.includes(q)) return true;
  // Staff type a local number (0803...), the saved one may start +234803...: ignore leading zeros.
  const d = digits(q).replace(/^0+/, "");
  return d.length >= 3 && digits(stay.phone).includes(d);
}

export function roomMatches(room: ReceptionRoom, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  return norm(`${room.code} ${room.typeName} ${room.status} ${room.occupant ?? ""}`).includes(q);
}

export function formatOwed(stay: Pick<ReceptionStay, "balanceOwed">, currency: string): string {
  if (stay.balanceOwed == null) return "Nothing billed yet";
  if (stay.balanceOwed <= 0) return "Nothing owed";
  try {
    return `${new Intl.NumberFormat("en-NG", { style: "currency", currency, maximumFractionDigits: 2 }).format(stay.balanceOwed)} owed`;
  } catch {
    return `${stay.balanceOwed.toFixed(2)} ${currency} owed`;
  }
}

export function savedTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Requests and notes made on this device that are not sent yet, newest last. */
export function waitingReceptionItems(items: Pick<OutboxItem, "kind" | "state" | "label" | "recordKey" | "message" | "seq" | "clientRef">[]) {
  const kinds: string[] = [...Object.values(RC_KINDS), ...Object.values(RC_STAY_KINDS), RC_PAYMENT_KIND];
  return items.filter((i) => kinds.includes(i.kind) && i.state !== "synced").sort((a, b) => a.seq - b.seq);
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
const cleanDue = (d: OfflineCheckInDue): OfflineCheckInDue => ({
  required: num(d.required),
  paid: num(d.paid),
  short: num(d.short),
  exempt: d.exempt === "company_billed" ? "company_billed" : null,
  reasonRequired: d.reasonRequired !== false,
});

/** Strips a snapshot down to the allowed fields. Applied on the server and again before saving, so nothing extra is ever kept. */
export function sanitizeSnapshot(raw: ReceptionSnapshot): ReceptionSnapshot {
  const stay = (s: ReceptionStay): ReceptionStay => ({
    reservationId: s.reservationId,
    guestId: s.guestId,
    confirmationCode: s.confirmationCode,
    guestName: s.guestName,
    phone: s.phone,
    roomCode: s.roomCode,
    roomType: s.roomType,
    arrivalAt: s.arrivalAt,
    departureAt: s.departureAt,
    status: s.status,
    isVip: s.isVip,
    balanceOwed: s.balanceOwed,
    ...(Array.isArray(s.missingDetails) ? { missingDetails: s.missingDetails.filter((f) => (CHECKIN_FIELDS as readonly string[]).includes(f)) } : {}),
    ...(s.checkInDue ? { checkInDue: cleanDue(s.checkInDue) } : {}),
  });
  return {
    slug: raw.slug,
    generatedAt: raw.generatedAt,
    currency: raw.currency,
    arrivals: raw.arrivals.map(stay),
    departures: raw.departures.map(stay),
    inHouse: raw.inHouse.map(stay),
    rooms: raw.rooms.map((r) => ({ id: r.id, code: r.code, floor: r.floor, typeName: r.typeName, status: r.status, occupant: r.occupant })),
  };
}
