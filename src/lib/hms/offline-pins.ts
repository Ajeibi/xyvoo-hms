import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getServerEnv } from "@/lib/env";
import type { Actor } from "@/lib/hms/attribution";
import { listSwitchablePeople } from "@/lib/hms/session-switch";
import { lookupActorSnapshot } from "@/lib/hms/audit";

/*
 * Offline PINs (offline plan OF-8, section 9). A device with no connection must still let a head of department
 * approve a void, or a colleague take the keys on a shared screen. So each device keeps a slow hash of the PINs
 * of the people allowed on it, never the PINs:
 *
 *   on the server  memberships.pin_offline_hash = pbkdf2$<iterations>$<person salt>$<PBKDF2(pin)>$<pin version>
 *                  made whenever the person sets or uses their PIN online (the server only sees the PIN then).
 *   on the device  check = HMAC(device salt, PBKDF2(pin)), so what one device holds is useless on another.
 *                  The device salt is worked out from the device id with a server secret, so it can't be guessed.
 *
 * The version is a short hash of the stored PIN hash: a new PIN (even the same digits) gives a new version, so
 * the server can tell, when an action approved offline arrives, that the PIN was changed in the meantime.
 * The hotel's old shared manager PIN is handled the same way from its stored hash.
 */

export const OFFLINE_PIN_ITERATIONS = 150_000;
const SCHEME = "pbkdf2";

const secret = () => process.env.HMS_LINK_SECRET || getServerEnv().serviceRoleKey;

/** The salt one device's PIN checks are made with. Stable for the device, unguessable without the server. */
export function deviceSaltFor(tenantId: string, deviceId: string): string {
  return createHmac("sha256", `hms-offline-pin:${secret()}`).update(`${tenantId}:${deviceId}`).digest("base64url").slice(0, 32);
}

/** A short fingerprint of a stored PIN hash. Changes whenever the PIN is set again. */
export function pinVersion(storedHash: string | null | undefined): string | null {
  if (!storedHash) return null;
  return createHash("sha256").update(storedHash).digest("hex").slice(0, 16);
}

function derive(secretText: string, salt: string, iterations: number): string {
  return pbkdf2Sync(secretText, salt, iterations, 32, "sha256").toString("hex");
}

/** The offline verifier for a PIN just checked (or set) online, tied to the PIN hash it belongs to. */
export function makeOfflinePinHash(pin: string, pinHash: string): string {
  const salt = randomBytes(12).toString("hex");
  return `${SCHEME}$${OFFLINE_PIN_ITERATIONS}$${salt}$${derive(pin.trim(), salt, OFFLINE_PIN_ITERATIONS)}$${pinVersion(pinHash)}`;
}

type ParsedOffline = { iterations: number; salt: string; verifier: string; version: string };

function parseEntry(entry: string): ParsedOffline | null {
  const [scheme, iters, salt, verifier, version] = entry.split("$");
  const iterations = Number(iters);
  if (scheme !== SCHEME || !Number.isInteger(iterations) || iterations < 1000 || !salt || !verifier || !version) return null;
  return { iterations, salt, verifier, version };
}

/**
 * The stored column holds the current entry and, after a change, the one before it ("current;previous"), so an
 * approval made offline with the old PIN can still be proven, and then flagged as made with a changed PIN.
 */
function parseOfflineEntries(stored: string | null | undefined): ParsedOffline[] {
  if (!stored) return [];
  return stored.split(";").map(parseEntry).filter((e): e is ParsedOffline => Boolean(e));
}

function parseOfflineHash(stored: string | null | undefined): ParsedOffline | null {
  return parseOfflineEntries(stored)[0] ?? null;
}

/**
 * Proof that the PIN was really typed on the device for this one action: HMAC(PBKDF2(pin), clientRef). The device
 * can only make it after checking the PIN, the server checks it against the verifier it keeps, and it is worthless
 * for any other action. The PIN itself never sits in the outbox.
 */
export function pinProof(verifierHex: string, clientRef: string): string {
  return createHmac("sha256", verifierHex).update(clientRef).digest("hex");
}

/** What a device checks a typed PIN against: HMAC(device salt, verifier). */
function deviceCheck(deviceSalt: string, verifierHex: string): string {
  return createHmac("sha256", deviceSalt).update(verifierHex).digest("hex");
}

/**
 * Keeps the offline verifier in step after a PIN was set or used online. Best effort and quiet: before migration
 * 20270114100000 the column doesn't exist, and offline approval then simply isn't offered.
 */
export async function rememberOfflinePin(service: SupabaseClient, tenantId: string, userId: string, pin: string, pinHash: string | null | undefined) {
  if (!pinHash) return;
  try {
    const { data } = await service.schema("hotel").from("memberships").select("pin_offline_hash").eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle();
    const stored = (data as { pin_offline_hash?: string | null } | null)?.pin_offline_hash ?? null;
    const current = parseOfflineHash(stored);
    if (current && current.version === pinVersion(pinHash)) return;
    // The entry for the old PIN stays behind the new one, for actions approved offline before the change.
    const previous = stored ? stored.split(";")[0] : null;
    const next = [makeOfflinePinHash(pin, pinHash), previous].filter(Boolean).join(";");
    await service.schema("hotel").from("memberships").update({ pin_offline_hash: next }).eq("tenant_id", tenantId).eq("user_id", userId);
  } catch {
    /* never in the way of the PIN itself */
  }
}

// ---- the list a device keeps ----------------------------------------------------------------

export type DevicePinEntry = {
  userId: string;
  name: string;
  department: string | null;
  staffLevel: "hod" | "staff";
  role: string;
  /** May take the keys on this screen. */
  canSwitch: boolean;
  /** May approve (owner, admin or head of department). */
  canApprove: boolean;
  salt: string;
  iterations: number;
  check: string;
  version: string;
};

export type DevicePinList = {
  deviceSalt: string;
  /** The person the server sees as acting now, with their department (approvals are for their department). */
  acting: { userId: string; department: string | null; role: string; staffLevel: "hod" | "staff" };
  people: DevicePinEntry[];
  /** The hotel's old shared manager PIN, if it has one. */
  shared: { salt: string; iterations: number; check: string; version: string } | null;
  /** People allowed here who have a PIN but haven't used it online since offline PINs arrived. */
  missing: string[];
  fetchedAt: number;
};

type MemberRow = {
  user_id: string;
  role: string;
  department_role: string | null;
  staff_level: string | null;
  status: string | null;
  pin_hash: string | null;
  pin_locked_at: string | null;
  pin_offline_hash: string | null;
};

const isAdminRole = (role: string) => role === "owner" || role === "admin";

/** Shared PIN salt: one per hotel, from the server secret. */
function sharedSaltFor(tenantId: string) {
  return createHmac("sha256", `hms-shared-pin:${secret()}`).update(tenantId).digest("hex").slice(0, 24);
}

/**
 * The PIN checks a device may hold: the people its login can switch to, and those who may approve for them
 * (owners and admins, and heads of the departments involved). Null before the migration.
 */
export async function devicePinList(
  service: SupabaseClient,
  args: { tenantId: string; sessionUserId: string; acting: { userId: string; department: string | null; role: string; staffLevel: "hod" | "staff" }; deviceId: string },
): Promise<DevicePinList | null> {
  const [{ data, error }, switchable, { data: settings }] = await Promise.all([
    service.schema("hotel").from("memberships").select("user_id, role, department_role, staff_level, status, pin_hash, pin_locked_at, pin_offline_hash").eq("tenant_id", args.tenantId),
    listSwitchablePeople(service, args.tenantId, args.sessionUserId),
    service.schema("hotel").from("tenant_folio_settings").select("manager_pin_hash").eq("tenant_id", args.tenantId).maybeSingle(),
  ]);
  if (error) return null;
  const rows = (data ?? []) as MemberRow[];
  const canSwitch = new Map(switchable.filter((p) => p.hasPin && !p.pinLocked).map((p) => [p.userId, p]));
  const departments = new Set<string>([args.acting.department, ...switchable.map((p) => p.department)].filter((d): d is string => Boolean(d)));
  const sessionIsAdmin = rows.some((r) => r.user_id === args.sessionUserId && isAdminRole(r.role));

  const deviceSalt = deviceSaltFor(args.tenantId, args.deviceId);
  const people: DevicePinEntry[] = [];
  const missing: string[] = [];
  const wanted = rows.flatMap((row) => {
    if (row.status === "suspended" || row.pin_locked_at || !row.pin_hash) return [];
    const staffLevel: "hod" | "staff" = row.staff_level === "staff" ? "staff" : "hod";
    const approver = isAdminRole(row.role) || (staffLevel === "hod" && Boolean(row.department_role) && (sessionIsAdmin || departments.has(row.department_role!)));
    const switchTo = canSwitch.get(row.user_id);
    return approver || switchTo ? [{ row, staffLevel, approver, switchTo }] : [];
  });
  // Names of approvers this login can't switch to, looked up together.
  const names = await Promise.all(
    wanted.map((w) => (w.switchTo ? w.switchTo.name : lookupActorSnapshot(service, args.tenantId, w.row.user_id).then((s) => s?.name ?? null).catch(() => null))),
  );
  for (const [i, { row, staffLevel, approver, switchTo }] of wanted.entries()) {
    const parsed = parseOfflineHash(row.pin_offline_hash);
    const version = pinVersion(row.pin_hash)!;
    const name = names[i] ?? "Staff";
    if (!parsed || parsed.version !== version) {
      missing.push(name);
      continue;
    }
    people.push({
      userId: row.user_id,
      name,
      department: row.department_role,
      staffLevel,
      role: row.role,
      canSwitch: Boolean(switchTo),
      canApprove: approver,
      salt: parsed.salt,
      iterations: parsed.iterations,
      check: deviceCheck(deviceSalt, parsed.verifier),
      version,
    });
  }

  let shared: DevicePinList["shared"] = null;
  const managerHash = (settings as { manager_pin_hash?: string | null } | null)?.manager_pin_hash;
  if (managerHash) {
    const salt = sharedSaltFor(args.tenantId);
    // The device hashes sha256(pin) the same way, so this needs only the stored hash.
    shared = { salt, iterations: OFFLINE_PIN_ITERATIONS, check: deviceCheck(deviceSalt, derive(managerHash, salt, OFFLINE_PIN_ITERATIONS)), version: pinVersion(managerHash)! };
  }

  return { deviceSalt, acting: args.acting, people, shared, missing, fetchedAt: Date.now() };
}

// ---- checking an action approved offline, when it arrives --------------------------------------

/** What hmsMutate puts in place of the PIN when an approval was checked on the device. */
export const offlinePinSchema = z.object({
  /** The approver, or null for the hotel's shared manager PIN. */
  userId: z.string().uuid().nullable(),
  version: z.string().max(32),
  /** pinProof(verifier, clientRef): only a device where the PIN was typed can make it. */
  proof: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.string().max(40).optional(),
});
export type OfflinePinClaim = z.infer<typeof offlinePinSchema>;

/** Someone took the keys offline on a shared screen; their actions carry this. */
export const actingAsSchema = z.object({ userId: z.string().uuid(), version: z.string().max(32), proof: z.string().regex(/^[0-9a-f]{64}$/) });
export type ActingAsClaim = z.infer<typeof actingAsSchema>;

/** Which of a person's stored verifiers (current, or the one before a change) the proof was made with. */
async function proofMatch(service: SupabaseClient, tenantId: string, userId: string, proof: string, clientRef: string): Promise<"current" | "previous" | null> {
  const { data } = await service.schema("hotel").from("memberships").select("pin_hash, pin_offline_hash").eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle();
  const row = data as { pin_hash: string | null; pin_offline_hash: string | null } | null;
  const entries = parseOfflineEntries(row?.pin_offline_hash);
  const current = pinVersion(row?.pin_hash);
  for (const entry of entries) {
    if (sameHex(pinProof(entry.verifier, clientRef), proof)) return entry.version === current ? "current" : "previous";
  }
  return null;
}

export type OfflineApprovalCheck =
  /** The PIN was really typed: the approval stands (`flag` null) or stands but needs a look. `approver` null = shared PIN. */
  | { ok: true; approver: { userId: string; name: string } | null; flag: string | null }
  /** The proof doesn't match any PIN this person has had: not approved. */
  | { ok: false; message: string };

/**
 * Re-checks an approval made offline. The PIN itself never left the device; it sent a proof only a device where the
 * PIN was typed can make. The server checks the proof, that the approver is still active and still allowed to
 * approve for this person, and that the PIN is still the one they have now.
 */
export async function checkOfflineApproval(service: SupabaseClient, tenantId: string, claim: OfflinePinClaim, actor: Actor | null, clientRef: string): Promise<OfflineApprovalCheck> {
  if (claim.userId === null) {
    const { data } = await service.schema("hotel").from("tenant_folio_settings").select("manager_pin_hash").eq("tenant_id", tenantId).maybeSingle();
    const hash = (data as { manager_pin_hash?: string | null } | null)?.manager_pin_hash ?? null;
    if (hash && pinVersion(hash) === claim.version && sameHex(pinProof(derive(hash, sharedSaltFor(tenantId), OFFLINE_PIN_ITERATIONS), clientRef), claim.proof)) {
      return { ok: true, approver: null, flag: null };
    }
    if (pinVersion(hash) === claim.version) return { ok: false, message: "The manager PIN sent with this offline approval doesn't match. It wasn't approved." };
    // The shared PIN was changed or removed since; the old one can't be proven any more.
    return { ok: false, message: "Approved offline with the hotel's manager PIN, which has been changed or removed since, so it can't be checked. Approve it again." };
  }

  const match = await proofMatch(service, tenantId, claim.userId, claim.proof, clientRef);
  if (!match) return { ok: false, message: "The PIN approval sent with this offline change couldn't be checked against the approver's PIN. It wasn't approved." };

  const { data } = await service
    .schema("hotel")
    .from("memberships")
    .select("user_id, role, department_role, staff_level, status, pin_hash")
    .eq("tenant_id", tenantId)
    .eq("user_id", claim.userId)
    .maybeSingle();
  const row = data as Pick<MemberRow, "user_id" | "role" | "department_role" | "staff_level" | "status" | "pin_hash"> | null;
  const snapshot = await lookupActorSnapshot(service, tenantId, claim.userId).catch(() => null);
  const approver = { userId: claim.userId, name: snapshot?.name ?? "Manager" };
  if (!row) return { ok: true, approver, flag: `Approved offline by ${approver.name}, who is no longer at this hotel. Check this was allowed.` };
  if (row.status === "suspended") return { ok: true, approver, flag: `Approved offline by ${approver.name}, whose login has been suspended since. Check this was allowed.` };
  const isAdmin = isAdminRole(row.role);
  const sameDept = row.staff_level !== "staff" && Boolean(actor?.department) && row.department_role === actor?.department;
  if (actor && row.user_id === actor.userId) return { ok: true, approver, flag: `${approver.name} approved their own action offline. Check this was allowed.` };
  if (!isAdmin && !sameDept) return { ok: true, approver, flag: `Approved offline by ${approver.name}, who can't approve for ${actor?.name ?? "this person"} now. Check this was allowed.` };
  if (match === "previous" || pinVersion(row.pin_hash) !== claim.version) {
    return { ok: true, approver, flag: `Approved offline with ${approver.name}'s PIN, which has been changed since. Check with ${approver.name} that they approved this.` };
  }
  return { ok: true, approver, flag: null };
}

export type ActingAsCheck = { actor: Actor | null; flag: string | null };

/** The proof for a person who took the keys offline: tied to the action, separate from approvals. */
export const actingProofRef = (clientRef: string) => `acting:${clientRef}`;

/**
 * Someone took the keys offline. Their actions are stamped with them when the screen's login may switch to them
 * and the proof shows their PIN was typed; otherwise the action stays with the login and is flagged.
 */
export async function checkActingAs(service: SupabaseClient, tenantId: string, sessionUserId: string, claim: ActingAsClaim, clientRef: string): Promise<ActingAsCheck> {
  const people = await listSwitchablePeople(service, tenantId, sessionUserId);
  const person = people.find((p) => p.userId === claim.userId);
  if (!person) return { actor: null, flag: "Made offline by someone this screen can no longer switch to. It was saved under the screen's own login." };
  const match = await proofMatch(service, tenantId, claim.userId, claim.proof, actingProofRef(clientRef));
  if (!match) return { actor: null, flag: `Made offline as ${person.name}, but their PIN couldn't be checked. It was saved under the screen's own login.` };
  const { data } = await service.schema("hotel").from("memberships").select("role, status, pin_hash").eq("tenant_id", tenantId).eq("user_id", claim.userId).maybeSingle();
  const row = data as { role: string; status: string | null; pin_hash: string | null } | null;
  const actor: Actor = { userId: person.userId, name: person.name, department: person.department || null, staffLevel: person.staffLevel, role: row?.role ?? "staff" };
  if (!row || row.status === "suspended") return { actor: null, flag: `Made offline by ${person.name}, whose login has been suspended since. It was saved under the screen's own login.` };
  if (match === "previous" || pinVersion(row.pin_hash) !== claim.version) {
    return { actor, flag: `${person.name} took the keys offline with a PIN that has been changed since. Check with ${person.name} that this was them.` };
  }
  return { actor, flag: null };
}

/** Constant-time compare for hex strings (used in tests and by the failure report). */
export function sameHex(a: string, b: string) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export const __test = { derive, deviceCheck, parseOfflineHash, sharedSaltFor };
