import { createHash, randomBytes, randomInt, timingSafeEqual } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { emitNotification, writeAuditLog } from "@/lib/hms/front-desk-ops";
import { rateLimitShared } from "@/lib/rate-limit";
import { recordRoomOrderLimitHit } from "@/lib/hms/room-orders/abuse";
import { getRoomOrderSettings, type RoomOrderWay } from "@/lib/hms/room-orders/settings";

/**
 * How a guest proves they are in the room before ordering (docs/HMS_ROOM_SERVICE_PLAN.md, RS-2).
 * Server only. Three ways in (room QR + surname, "My stay" link, room + surname + PIN), all ending
 * in one room session kept in an httpOnly cookie. Every secret, PIN and token is stored hashed.
 *
 * Every failure (unknown room, wrong name, wrong PIN, stay not in the room, locked room, rate
 * limit, ordering switched off) gives the same neutral answer, so nothing can be learnt by guessing.
 */

export const ROOM_ORDER_NEUTRAL_ERROR = "We couldn't match that room and name.";
export const ROOM_ORDER_COOKIE = "xyv_room_order";
export const ROOM_SESSION_HOURS = 24;
export const MAX_ROOM_FAILURES = 5;
export const ROOM_LOCK_MINUTES = 15;

const IP_LIMIT = { limit: 20, windowMs: 10 * 60 * 1000 };
const ROOM_LIMIT = { limit: 10, windowMs: 10 * 60 * 1000 };

// ---------------------------------------------------------------------------------------------
// Pure rules (unit tested)

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The PIN is hashed with the stay's id, so the same 4 digits on two stays never share a hash. */
export function hashStayPin(reservationId: string, pin: string): string {
  return hashSecret(`room-order-pin:${reservationId}:${pin.trim()}`);
}

export function sameHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** "Ñúñez-O'Brien " → "nunezobrien": no case, accents, spaces, hyphens or apostrophes. */
export function normalizeSurname(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** The typed surname matches the last name of any guest on the stay, not only the primary one. */
export function surnameMatchesStay(typed: string | null | undefined, guestLastNames: (string | null | undefined)[]): boolean {
  const want = normalizeSurname(typed);
  if (want.length < 2) return false;
  return guestLastNames.some((name) => {
    const have = normalizeSurname(name);
    return have.length > 0 && have === want;
  });
}

export type StayForRoom = { status: string; roomUnitId: string | null };

/** The stay must be checked in and assigned to this room right now. */
export function stayIsInRoom(stay: StayForRoom | null | undefined, roomUnitId: string): boolean {
  return Boolean(stay && stay.status === "checked_in" && stay.roomUnitId && stay.roomUnitId === roomUnitId);
}

export function roomIsLocked(lockedUntil: string | null | undefined, now: Date): boolean {
  return Boolean(lockedUntil && new Date(lockedUntil).getTime() > now.getTime());
}

/** One more wrong try on a room: the fifth locks it for 15 minutes and starts the count again. */
export function nextRoomFailure(failedTries: number, now: Date): { failedTries: number; lockedUntil: string | null; justLocked: boolean } {
  const tries = Math.max(0, failedTries) + 1;
  if (tries >= MAX_ROOM_FAILURES) {
    return { failedTries: 0, lockedUntil: new Date(now.getTime() + ROOM_LOCK_MINUTES * 60 * 1000).toISOString(), justLocked: true };
  }
  return { failedTries: tries, lockedUntil: null, justLocked: false };
}

export type SessionRow = { roomUnitId: string; expiresAt: string; endedAt: string | null };

/**
 * Is a room session still good? It ends when it expires, when the stay is no longer checked in,
 * or when it was ended. When the stay moved room the session follows it (`moveTo`).
 */
export function checkRoomSession(
  session: SessionRow,
  stay: StayForRoom | null | undefined,
  now: Date,
): { ok: true; moveTo: string | null } | { ok: false; reason: "ended" | "expired" | "not_in_house" } {
  if (session.endedAt) return { ok: false, reason: "ended" };
  if (new Date(session.expiresAt).getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (!stay || stay.status !== "checked_in" || !stay.roomUnitId) return { ok: false, reason: "not_in_house" };
  return { ok: true, moveTo: stay.roomUnitId !== session.roomUnitId ? stay.roomUnitId : null };
}

export function sessionExpiry(now: Date): string {
  return new Date(now.getTime() + ROOM_SESSION_HOURS * 60 * 60 * 1000).toISOString();
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function newPublicCode(): string {
  let out = "";
  for (let i = 0; i < 10; i += 1) out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  return out;
}

export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      const value = part.slice(i + 1).trim();
      try {
        return decodeURIComponent(value) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Cookie settings for a room session: httpOnly, only on this hotel's own address (no domain). */
export function roomSessionCookie(token: string, expiresAt: string) {
  return {
    name: ROOM_ORDER_COOKIE,
    value: token,
    options: { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", expires: new Date(expiresAt) },
  };
}

// ---------------------------------------------------------------------------------------------
// Room keys

type KeyRow = { id: string; room_unit_id: string; public_code: string; secret_hash: string; failed_tries: number | null; locked_until: string | null };
const KEY_COLUMNS = "id,room_unit_id,public_code,secret_hash,failed_tries,locked_until";

/** The room's key, made the first time it is needed. The public code never changes once made. */
export async function ensureRoomKey(db: SupabaseClient, tenantId: string, roomUnitId: string): Promise<{ publicCode: string }> {
  const { data } = await db.schema("hotel").from("room_order_keys").select("public_code").eq("tenant_id", tenantId).eq("room_unit_id", roomUnitId).maybeSingle();
  if (data?.public_code) return { publicCode: data.public_code as string };
  const created = await rotateRoomKey(db, { tenantId, roomUnitId });
  return { publicCode: created.publicCode };
}

/**
 * A new secret for the room, at checkout and on a room move. Clears the wrong-try lock and ends
 * every open session on the room whose stay has left; a stay that moved takes its sessions with it.
 */
export async function rotateRoomKey(
  db: SupabaseClient,
  input: { tenantId: string; roomUnitId: string },
): Promise<{ publicCode: string; secret: string; sessionsEnded: number; sessionsMoved: number }> {
  const { tenantId, roomUnitId } = input;
  const secret = newToken();
  const nowIso = new Date().toISOString();
  const fresh = { secret_hash: hashSecret(secret), rotated_at: nowIso, failed_tries: 0, last_failed_at: null, locked_until: null };

  const { data: existing } = await db.schema("hotel").from("room_order_keys").select("id,public_code").eq("tenant_id", tenantId).eq("room_unit_id", roomUnitId).maybeSingle();
  let publicCode: string;
  if (existing) {
    const { error } = await db.schema("hotel").from("room_order_keys").update(fresh).eq("id", existing.id);
    if (error) throw new Error(`room key not rotated: ${error.message}`);
    publicCode = existing.public_code as string;
  } else {
    publicCode = newPublicCode();
    const { error } = await db.schema("hotel").from("room_order_keys").insert({ tenant_id: tenantId, room_unit_id: roomUnitId, public_code: publicCode, ...fresh });
    if (error) throw new Error(`room key not made: ${error.message}`);
  }

  const { data: open } = await db
    .schema("hotel")
    .from("room_order_sessions")
    .select("id,reservation_id")
    .eq("tenant_id", tenantId)
    .eq("room_unit_id", roomUnitId)
    .is("ended_at", null);
  let sessionsEnded = 0;
  let sessionsMoved = 0;
  const rows = (open ?? []) as { id: string; reservation_id: string }[];
  if (rows.length > 0) {
    const stayIds = [...new Set(rows.map((r) => r.reservation_id))];
    const { data: stays } = await db.schema("hotel").from("reservations").select("id,status,room_unit_id").eq("tenant_id", tenantId).in("id", stayIds);
    const byId = new Map(((stays ?? []) as { id: string; status: string; room_unit_id: string | null }[]).map((s) => [s.id, s]));
    for (const row of rows) {
      const stay = byId.get(row.reservation_id);
      if (stay?.status === "checked_in" && stay.room_unit_id === roomUnitId) continue;
      if (stay?.status === "checked_in" && stay.room_unit_id) {
        await db.schema("hotel").from("room_order_sessions").update({ room_unit_id: stay.room_unit_id }).eq("id", row.id);
        sessionsMoved += 1;
      } else {
        await db.schema("hotel").from("room_order_sessions").update({ ended_at: nowIso, ended_reason: "checked_out" }).eq("id", row.id);
        sessionsEnded += 1;
      }
    }
  }
  return { publicCode, secret, sessionsEnded, sessionsMoved };
}

/** Rotate without ever holding up the front-desk action that called it. */
export async function rotateRoomKeySafely(db: SupabaseClient, input: { tenantId: string; roomUnitId: string }, where: string): Promise<void> {
  try {
    await rotateRoomKey(db, input);
  } catch (e) {
    console.warn(`[${where}] room order key not rotated`, e);
  }
}

// ---------------------------------------------------------------------------------------------
// Stay PIN and "My stay" link

/**
 * A new 4-digit PIN and "My stay" link token for the stay, made at check-in. Both are returned
 * once to be shown or sent; only their hashes are kept. Issuing again replaces the old ones.
 */
export async function issueStayPin(db: SupabaseClient, input: { tenantId: string; reservationId: string }): Promise<{ pin: string; linkToken: string }> {
  const pin = String(randomInt(0, 10000)).padStart(4, "0");
  const linkToken = newToken();
  const { error } = await db
    .schema("hotel")
    .from("reservations")
    .update({ room_order_pin: hashStayPin(input.reservationId, pin), room_order_link_hash: hashSecret(linkToken) })
    .eq("tenant_id", input.tenantId)
    .eq("id", input.reservationId);
  if (error) throw new Error(`stay PIN not saved: ${error.message}`);
  return { pin, linkToken };
}

/** For check-in routes: a PIN when it could be made, null (and a log line) when not. */
export async function issueStayPinSafely(db: SupabaseClient, input: { tenantId: string; reservationId: string }, where: string): Promise<{ pin: string; linkToken: string } | null> {
  try {
    return await issueStayPin(db, input);
  } catch (e) {
    console.warn(`[${where}] room order PIN not issued`, e);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Opening and reading a session

export type OpenRoomSessionInput = {
  tenantId: string;
  ip: string;
  way: RoomOrderWay;
  publicCode?: string;
  secret?: string;
  roomCode?: string;
  surname?: string;
  pin?: string;
  stayLinkToken?: string;
};

export type RoomSession = {
  sessionId: string;
  reservationId: string;
  roomUnitId: string;
  roomCode: string;
  wayIn: RoomOrderWay;
  expiresAt: string;
};

export type OpenRoomSessionResult = ({ ok: true; token: string } & RoomSession) | { ok: false; error: string; retryAfterSeconds?: number };

type StayRow = {
  id: string;
  status: string;
  room_unit_id: string | null;
  room_order_pin: string | null;
  reservation_guests: { guests: { last_name: string | null } | { last_name: string | null }[] | null }[] | null;
};
const STAY_COLUMNS = "id,status,room_unit_id,room_order_pin,reservation_guests(guests(last_name))";

function guestLastNames(stay: StayRow): (string | null)[] {
  const names: (string | null)[] = [];
  for (const link of stay.reservation_guests ?? []) {
    const g = link.guests;
    for (const one of Array.isArray(g) ? g : g ? [g] : []) names.push(one.last_name);
  }
  return names;
}

const fail = (retryAfterSeconds?: number): OpenRoomSessionResult => ({ ok: false, error: ROOM_ORDER_NEUTRAL_ERROR, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) });

async function findKey(db: SupabaseClient, tenantId: string, by: { publicCode?: string; roomUnitId?: string }): Promise<KeyRow | null> {
  let q = db.schema("hotel").from("room_order_keys").select(KEY_COLUMNS).eq("tenant_id", tenantId);
  if (by.publicCode) q = q.eq("public_code", by.publicCode);
  else if (by.roomUnitId) q = q.eq("room_unit_id", by.roomUnitId);
  else return null;
  const { data } = await q.maybeSingle();
  return (data as KeyRow | null) ?? null;
}

async function stayInRoom(db: SupabaseClient, tenantId: string, roomUnitId: string): Promise<StayRow | null> {
  const { data } = await db
    .schema("hotel")
    .from("reservations")
    .select(STAY_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("room_unit_id", roomUnitId)
    .eq("status", "checked_in")
    .limit(1);
  return ((data ?? [])[0] as StayRow | undefined) ?? null;
}

async function recordRoomFailure(db: SupabaseClient, tenantId: string, key: KeyRow, roomCode: string | null, lastIp?: string): Promise<void> {
  const now = new Date();
  const next = nextRoomFailure(key.failed_tries ?? 0, now);
  await db
    .schema("hotel")
    .from("room_order_keys")
    .update({ failed_tries: next.failedTries, last_failed_at: now.toISOString(), ...(next.lockedUntil ? { locked_until: next.lockedUntil } : {}) })
    .eq("id", key.id);
  if (!next.justLocked) return;
  const label = roomCode ? `Room ${roomCode}` : "A room";
  await emitNotification({
    tenantId,
    type: "room_order_locked",
    title: "Room ordering locked",
    body: `${label}: ${MAX_ROOM_FAILURES} wrong sign-in tries for in-room ordering. Locked for ${ROOM_LOCK_MINUTES} minutes.`,
    severity: "warning",
    entityType: "room_unit",
    entityId: key.room_unit_id,
  });
  await writeAuditLog({ tenantId, actorUserId: null, action: "room_order_locked", entityType: "room_unit", entityId: key.room_unit_id, after: { room_code: roomCode, locked_until: next.lockedUntil, ip: lastIp ? lastIp.slice(0, 64) : null } }).catch(() => undefined);
}

async function roomCodeFor(db: SupabaseClient, tenantId: string, roomUnitId: string): Promise<string | null> {
  const { data } = await db.schema("hotel").from("room_units").select("room_code").eq("tenant_id", tenantId).eq("id", roomUnitId).maybeSingle();
  return (data?.room_code as string | undefined) ?? null;
}

async function startSession(db: SupabaseClient, input: { tenantId: string; reservationId: string; roomUnitId: string; roomCode: string; way: RoomOrderWay; ip: string }): Promise<OpenRoomSessionResult> {
  const token = newToken();
  const now = new Date();
  const expiresAt = sessionExpiry(now);
  const { data, error } = await db
    .schema("hotel")
    .from("room_order_sessions")
    .insert({
      tenant_id: input.tenantId,
      reservation_id: input.reservationId,
      room_unit_id: input.roomUnitId,
      token_hash: hashSecret(token),
      way_in: input.way,
      expires_at: expiresAt,
      last_used_at: now.toISOString(),
      last_ip: input.ip.slice(0, 64),
    })
    .select("id")
    .single();
  if (error || !data) {
    console.error("[room orders] session not saved", error?.message);
    return fail();
  }
  return { ok: true, token, sessionId: data.id as string, reservationId: input.reservationId, roomUnitId: input.roomUnitId, roomCode: input.roomCode, wayIn: input.way, expiresAt };
}

/** Signs a guest in by one of the three ways. Any failure is the one neutral error. */
export async function openRoomSession(db: SupabaseClient, input: OpenRoomSessionInput): Promise<OpenRoomSessionResult> {
  const { tenantId, way } = input;

  const ipLimit = await rateLimitShared(`room-order-open:ip:${input.ip}`, IP_LIMIT.limit, IP_LIMIT.windowMs);
  if (!ipLimit.ok) {
    await recordRoomOrderLimitHit({ tenantId, kind: "sign_in_ip", key: input.ip, ip: input.ip, retryAfterSeconds: ipLimit.retryAfterSeconds });
    return fail(ipLimit.retryAfterSeconds);
  }

  const settings = await getRoomOrderSettings(db, tenantId);
  if (!settings.enabled || !settings.acceptWays.includes(way)) return fail();

  if (way === "link") {
    const token = input.stayLinkToken?.trim();
    if (!token || token.length < 20) return fail();
    const { data } = await db.schema("hotel").from("reservations").select(STAY_COLUMNS).eq("tenant_id", tenantId).eq("room_order_link_hash", hashSecret(token)).maybeSingle();
    const stay = data as StayRow | null;
    if (!stay || !stay.room_unit_id || !stayIsInRoom({ status: stay.status, roomUnitId: stay.room_unit_id }, stay.room_unit_id)) return fail();
    const roomCode = await roomCodeFor(db, tenantId, stay.room_unit_id);
    if (!roomCode) return fail();
    return startSession(db, { tenantId, reservationId: stay.id, roomUnitId: stay.room_unit_id, roomCode, way, ip: input.ip });
  }

  // QR and PIN: find the room first, then hold the room to its own limit and lock.
  let key: KeyRow | null = null;
  let roomCode: string | null = null;
  if (way === "qr") {
    const code = input.publicCode?.trim().toLowerCase();
    if (!code || code.length > 40) return fail();
    const roomLimit = await rateLimitShared(`room-order-open:room:${tenantId}:${code}`, ROOM_LIMIT.limit, ROOM_LIMIT.windowMs);
    key = await findKey(db, tenantId, { publicCode: code });
    if (!roomLimit.ok) {
      const limitedRoom = key ? await roomCodeFor(db, tenantId, key.room_unit_id) : null;
      await recordRoomOrderLimitHit({ tenantId, kind: "sign_in_room", key: code, ip: input.ip, roomCode: limitedRoom, roomUnitId: key?.room_unit_id ?? null, retryAfterSeconds: roomLimit.retryAfterSeconds });
      return fail(roomLimit.retryAfterSeconds);
    }
    if (!key) return fail();
    roomCode = await roomCodeFor(db, tenantId, key.room_unit_id);
  } else {
    const typedRoom = input.roomCode?.trim();
    if (!typedRoom || typedRoom.length > 20) return fail();
    const roomLimit = await rateLimitShared(`room-order-open:room:${tenantId}:${typedRoom.toLowerCase()}`, ROOM_LIMIT.limit, ROOM_LIMIT.windowMs);
    if (!roomLimit.ok) {
      await recordRoomOrderLimitHit({ tenantId, kind: "sign_in_room", key: typedRoom.toLowerCase(), ip: input.ip, roomCode: typedRoom, retryAfterSeconds: roomLimit.retryAfterSeconds });
      return fail(roomLimit.retryAfterSeconds);
    }
    const { data: unit } = await db.schema("hotel").from("room_units").select("id,room_code").eq("tenant_id", tenantId).eq("room_code", typedRoom).limit(1);
    const room = (unit ?? [])[0] as { id: string; room_code: string } | undefined;
    if (!room) return fail();
    roomCode = room.room_code;
    key = await findKey(db, tenantId, { roomUnitId: room.id });
    if (!key) {
      await ensureRoomKey(db, tenantId, room.id);
      key = await findKey(db, tenantId, { roomUnitId: room.id });
    }
    if (!key) return fail();
  }

  if (roomIsLocked(key.locked_until, new Date())) return fail();

  const stay = await stayInRoom(db, tenantId, key.room_unit_id);
  const secretOk = way !== "qr" || !input.secret || sameHash(hashSecret(input.secret), key.secret_hash);
  const nameOk = stay ? surnameMatchesStay(input.surname, guestLastNames(stay)) : false;
  const pinOk = way !== "pin" || Boolean(stay && input.pin && /^\d{4}$/.test(input.pin.trim()) && sameHash(hashStayPin(stay.id, input.pin), stay.room_order_pin));

  if (!stay || !roomCode || !secretOk || !nameOk || !pinOk) {
    await recordRoomFailure(db, tenantId, key, roomCode, input.ip);
    return fail();
  }

  if ((key.failed_tries ?? 0) > 0) await db.schema("hotel").from("room_order_keys").update({ failed_tries: 0, last_failed_at: null }).eq("id", key.id);
  return startSession(db, { tenantId, reservationId: stay.id, roomUnitId: key.room_unit_id, roomCode, way, ip: input.ip });
}

/**
 * The guest's room session from the request cookie, or null. Checks it hasn't ended or expired,
 * that the stay is still checked in, and follows the stay to its new room after a move. Each use
 * renews it for another 24 hours; a session whose stay has left is ended.
 */
export async function readRoomSession(db: SupabaseClient, tenantId: string, request: Request, ip?: string): Promise<RoomSession | null> {
  const token = readCookie(request.headers.get("cookie"), ROOM_ORDER_COOKIE);
  if (!token || token.length < 20 || token.length > 100) return null;

  const { data } = await db
    .schema("hotel")
    .from("room_order_sessions")
    .select("id,reservation_id,room_unit_id,way_in,expires_at,ended_at")
    .eq("tenant_id", tenantId)
    .eq("token_hash", hashSecret(token))
    .maybeSingle();
  if (!data) return null;
  const row = data as { id: string; reservation_id: string; room_unit_id: string; way_in: RoomOrderWay; expires_at: string; ended_at: string | null };

  const { data: stayData } = await db.schema("hotel").from("reservations").select("status,room_unit_id").eq("tenant_id", tenantId).eq("id", row.reservation_id).maybeSingle();
  const stay = stayData ? { status: stayData.status as string, roomUnitId: (stayData.room_unit_id as string | null) ?? null } : null;

  const now = new Date();
  const check = checkRoomSession({ roomUnitId: row.room_unit_id, expiresAt: row.expires_at, endedAt: row.ended_at }, stay, now);
  if (!check.ok) {
    if (check.reason !== "ended") {
      await db.schema("hotel").from("room_order_sessions").update({ ended_at: now.toISOString(), ended_reason: check.reason }).eq("id", row.id);
    }
    return null;
  }

  const roomUnitId = check.moveTo ?? row.room_unit_id;
  const roomCode = await roomCodeFor(db, tenantId, roomUnitId);
  if (!roomCode) return null;
  const expiresAt = sessionExpiry(now);
  await db
    .schema("hotel")
    .from("room_order_sessions")
    .update({ room_unit_id: roomUnitId, expires_at: expiresAt, last_used_at: now.toISOString(), ...(ip ? { last_ip: ip.slice(0, 64) } : {}) })
    .eq("id", row.id);

  return { sessionId: row.id, reservationId: row.reservation_id, roomUnitId, roomCode, wayIn: row.way_in, expiresAt };
}
