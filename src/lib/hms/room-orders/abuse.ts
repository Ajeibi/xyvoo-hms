import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { rateLimit } from "@/lib/rate-limit";

/**
 * Abuse checks for in-room ordering (docs/HMS_ROOM_SERVICE_PLAN.md, RS-9). Rate-limit hits on the
 * guest sign-in and ordering routes go to the activity log as `room_order_rate_limited`, next to
 * `room_order_locked` (5 wrong sign-in tries on one room). Server only.
 *
 * One line per limit and window on this server is enough to see an attack without the log itself
 * being flooded by it, so repeat hits inside the window are not written again.
 */

export type RoomOrderLimitKind = "sign_in_ip" | "sign_in_room" | "order_ip" | "order_session" | "refresh_session";

const KIND_TEXT: Record<RoomOrderLimitKind, string> = {
  sign_in_ip: "Too many sign-in tries from one device",
  sign_in_room: "Too many sign-in tries on one room",
  order_ip: "Too many orders from one device",
  order_session: "Too many orders from one room session",
  refresh_session: "Too many refreshes from one room session",
};

const LOG_ONCE_PER_MS = 10 * 60 * 1000;

export async function recordRoomOrderLimitHit(input: {
  tenantId: string;
  kind: RoomOrderLimitKind;
  /** What the limit was keyed on (IP, room code or session id); only used to write one line per window. */
  key: string;
  ip?: string | null;
  roomCode?: string | null;
  roomUnitId?: string | null;
  retryAfterSeconds?: number;
}): Promise<void> {
  try {
    if (!rateLimit(`room-order-abuse-log:${input.tenantId}:${input.kind}:${input.key}`, 1, LOG_ONCE_PER_MS).ok) return;
    await writeAuditLog({
      tenantId: input.tenantId,
      actorUserId: null,
      action: "room_order_rate_limited",
      entityType: input.roomUnitId ? "room_unit" : "room_order",
      entityId: input.roomUnitId ?? null,
      after: {
        kind: input.kind,
        what: KIND_TEXT[input.kind],
        room_code: input.roomCode ?? null,
        ip: input.ip ? input.ip.slice(0, 64) : null,
        retry_after_seconds: input.retryAfterSeconds ?? null,
      },
    });
  } catch (e) {
    console.warn("[room orders] limit hit not logged", e);
  }
}

/* ---------- Wording for the activity log ---------- */

export const ROOM_ORDER_ACTION_LABELS: Record<string, string> = {
  room_order_placed: "Room order placed by guest",
  room_order_accepted: "Room order accepted",
  room_order_declined: "Room order declined",
  room_order_delivered: "Room order delivered",
  room_order_locked: "Room ordering locked (wrong sign-in tries)",
  room_order_rate_limited: "Room ordering rate limit hit",
};

/** The abuse lines, for the activity log's quick filter. */
export const ROOM_ORDER_ABUSE_ACTIONS = ["room_order_locked", "room_order_rate_limited"] as const;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function timeOf(iso: unknown): string | null {
  const s = str(iso);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** A short line saying what happened, from the log row's saved details. Null for other actions. */
export function roomOrderAuditDetail(action: string, after: Record<string, unknown> | null): string | null {
  const a = after ?? {};
  const room = str(a.room_code) ?? str(a.room);
  const roomText = room ? (room.toLowerCase().startsWith("room") ? room : `Room ${room}`) : null;
  switch (action) {
    case "room_order_locked": {
      const until = timeOf(a.locked_until);
      return [roomText ?? "A room", "5 wrong surname or PIN tries", until ? `locked until ${until}` : "locked for 15 minutes"].join(" · ");
    }
    case "room_order_rate_limited": {
      const parts = [str(a.what) ?? "Rate limit hit"];
      if (roomText) parts.push(roomText);
      if (str(a.ip)) parts.push(`from ${str(a.ip)}`);
      return parts.join(" · ");
    }
    case "room_order_declined":
      return str(a.reason) ? `Reason: ${str(a.reason)}` : null;
    case "room_order_placed":
    case "room_order_accepted":
    case "room_order_delivered":
      return roomText;
    default:
      return null;
  }
}
