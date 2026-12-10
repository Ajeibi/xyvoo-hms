/*
 * Offline PINs on the device (offline plan OF-8). While online the app keeps a list of PIN checks for the people
 * allowed on this screen (from /api/hms/app/pins). With no connection, a typed PIN is checked against it with the
 * same slow hash the server used, so:
 *   - a head of department can approve a void (or anything else that asks for a PIN), and
 *   - a colleague can take the keys on a shared screen.
 * The PIN is never stored. The queued action carries a proof made from it that only works for that one action;
 * the server checks it on sync and flags the action if the PIN was changed in the meantime.
 *
 * Five wrong PINs lock PIN actions on this device until it reaches the server again. The list lives in the
 * device store, so signing out, a suspension or removing the device wipes it with everything else.
 */

export const OFFLINE_PIN_MAX_TRIES = 5;

type Entry = {
  userId: string;
  name: string;
  department: string | null;
  staffLevel: "hod" | "staff";
  role: string;
  canSwitch: boolean;
  canApprove: boolean;
  salt: string;
  iterations: number;
  check: string;
  version: string;
};

export type PinList = {
  deviceSalt: string;
  acting: { userId: string; department: string | null; role: string; staffLevel: "hod" | "staff" };
  people: Entry[];
  shared: { salt: string; iterations: number; check: string; version: string } | null;
  missing: string[];
  fetchedAt: number;
};

export type OfflinePinClaim = { userId: string | null; version: string; proof: string; at: string };
export type ActingAsClaim = { userId: string; version: string; proof: string };

/** Who took the keys on this screen while offline. The verifier lets each of their actions carry a proof. */
type ActingLocal = { userId: string; name: string; department: string | null; staffLevel: "hod" | "staff"; role: string; version: string; verifier: string; at: number };

type Failures = { count: number; locked: boolean; misses: { userId: string | null; at: string }[] };

export type MetaStore = { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<void> };

const KEY_LIST = "pins.list";
const KEY_FAIL = "pins.failures";
const KEY_ACTING = "pins.acting";

// ---- crypto (WebCrypto, the same maths as src/lib/hms/offline-pins.ts) ----------------------------------------

const enc = new TextEncoder();
const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

async function pbkdf2Hex(secret: string, salt: string, iterations: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveBits"]);
  return toHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations }, key, 256));
}

async function hmacHex(keyText: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(keyText), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function sha256Hex(text: string) {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The verifier for this entry if the PIN is right, else null. */
async function verifierFor(pin: string, entry: { salt: string; iterations: number; check: string }, deviceSalt: string) {
  const verifier = await pbkdf2Hex(pin, entry.salt, entry.iterations);
  return sameText(await hmacHex(deviceSalt, verifier), entry.check) ? verifier : null;
}

/** Same as the server: proof = HMAC(verifier, clientRef). Acting proofs use "acting:<clientRef>". */
const proofFor = (verifier: string, ref: string) => hmacHex(verifier, ref);

// ---- the vault --------------------------------------------------------------------------------------------------

export type ApproveResult = { ok: true; claim: OfflinePinClaim; approverName: string } | { ok: false; message: string; code: "wrong_pin" | "locked" | "no_list" };
export type SwitchResult = { ok: true; name: string } | { ok: false; message: string; code: "wrong_pin" | "locked" | "no_list" | "not_allowed" };

export type PinVault = ReturnType<typeof createPinVault>;

export function createPinVault(deps: { slug: string; deviceId: () => string | null; meta: () => MetaStore | null; fetch?: typeof fetch }) {
  let list: PinList | null = null;
  let failures: Failures = { count: 0, locked: false, misses: [] };
  let acting: ActingLocal | null = null;
  let loaded = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  async function load() {
    if (loaded) return;
    const meta = deps.meta();
    if (!meta) return;
    loaded = true;
    list = (await meta.get<PinList>(KEY_LIST)) ?? null;
    failures = (await meta.get<Failures>(KEY_FAIL)) ?? failures;
    acting = (await meta.get<ActingLocal>(KEY_ACTING)) ?? null;
  }

  async function saveFailures() {
    await deps.meta()?.set(KEY_FAIL, failures).catch(() => undefined);
    emit();
  }

  async function miss(userId: string | null): Promise<{ message: string; code: "wrong_pin" | "locked" }> {
    failures = { count: failures.count + 1, locked: failures.count + 1 >= OFFLINE_PIN_MAX_TRIES, misses: [...failures.misses, { userId, at: new Date().toISOString() }].slice(-50) };
    await saveFailures();
    if (failures.locked) return { code: "locked", message: lockedMessage };
    const left = OFFLINE_PIN_MAX_TRIES - failures.count;
    return { code: "wrong_pin", message: `That PIN isn't right. ${left} ${left === 1 ? "try" : "tries"} left on this device before PINs are locked until it is back online.` };
  }

  const lockedMessage = "Too many wrong PINs on this device. PINs are locked until it is back online.";
  const noListMessage = "This device has no PIN list yet, so PINs can't be checked offline. Try again when you are back online.";

  /** The department approvals are for: whoever holds the keys now. */
  const actingNow = () => (acting ? { userId: acting.userId, department: acting.department } : list ? { userId: list.acting.userId, department: list.acting.department } : null);

  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async ready() {
      await load();
      return Boolean(list);
    },
    async locked() {
      await load();
      return failures.locked;
    },
    /** The person who took the keys offline, if any. */
    async actingPerson() {
      await load();
      return acting ? { userId: acting.userId, name: acting.name } : null;
    },
    async people() {
      await load();
      return list?.people ?? [];
    },

    /**
     * Online: fetch the list again, report wrong PINs typed offline, clear the lock. A person who took the keys
     * offline is let go here: the screen asks them to take the keys again, now checked by the server.
     */
    async refresh(): Promise<{ releasedActing: string | null }> {
      await load();
      const meta = deps.meta();
      const d = deps.deviceId();
      const f = deps.fetch ?? fetch;
      if (!meta || !d) return { releasedActing: null };
      if (failures.misses.length || failures.locked) {
        const res = await f("/api/hms/app/pins", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: deps.slug, d, failed: failures.misses, locked: failures.locked }),
          credentials: "same-origin",
          cache: "no-store",
        }).catch(() => null);
        if (!res || !res.ok) return { releasedActing: null };
      }
      failures = { count: 0, locked: false, misses: [] };
      await meta.set(KEY_FAIL, failures).catch(() => undefined);
      const res = await f(`/api/hms/app/pins?slug=${encodeURIComponent(deps.slug)}&d=${encodeURIComponent(d)}`, { cache: "no-store", credentials: "same-origin" }).catch(() => null);
      if (res?.ok) {
        const json = (await res.json().catch(() => null)) as ({ ready: boolean } & Partial<PinList>) | null;
        if (json?.ready && json.people && json.deviceSalt && json.acting) {
          const { ready: _ready, ...rest } = json;
          list = rest as PinList;
          await meta.set(KEY_LIST, list).catch(() => undefined);
        }
      }
      const released = acting?.name ?? null;
      if (acting) {
        acting = null;
        await meta.set(KEY_ACTING, null).catch(() => undefined);
      }
      emit();
      return { releasedActing: released };
    },

    /**
     * A PIN typed to approve something while offline. Checks it against the heads of department of whoever holds
     * the keys, the owners and admins, then the hotel's shared manager PIN. Returns what goes in the queued action.
     */
    async approve(pin: string, clientRef: string): Promise<ApproveResult> {
      await load();
      if (failures.locked) return { ok: false, code: "locked", message: lockedMessage };
      if (!list) return { ok: false, code: "no_list", message: noListMessage };
      const typed = pin.trim();
      const who = actingNow();
      const at = new Date().toISOString();
      for (const p of list.people) {
        if (!p.canApprove || p.userId === who?.userId) continue;
        const sameDept = p.staffLevel !== "staff" && Boolean(who?.department) && p.department === who?.department;
        if (p.role !== "owner" && p.role !== "admin" && !sameDept) continue;
        const verifier = await verifierFor(typed, p, list.deviceSalt);
        if (verifier) return { ok: true, approverName: p.name, claim: { userId: p.userId, version: p.version, proof: await proofFor(verifier, clientRef), at } };
      }
      if (list.shared) {
        const verifier = await verifierFor(await sha256Hex(typed), list.shared, list.deviceSalt);
        if (verifier) return { ok: true, approverName: "Manager PIN", claim: { userId: null, version: list.shared.version, proof: await proofFor(verifier, clientRef), at } };
      }
      const m = await miss(null);
      return { ok: false, ...m };
    },

    /** Take the keys on this screen while offline. */
    async switchTo(userId: string, pin: string): Promise<SwitchResult> {
      await load();
      if (failures.locked) return { ok: false, code: "locked", message: lockedMessage };
      if (!list) return { ok: false, code: "no_list", message: noListMessage };
      const p = list.people.find((x) => x.userId === userId && x.canSwitch);
      if (!p) return { ok: false, code: "not_allowed", message: "That person's PIN isn't on this device yet, so they can't take the keys until it is back online." };
      const verifier = await verifierFor(pin.trim(), p, list.deviceSalt);
      if (!verifier) {
        const m = await miss(userId);
        return { ok: false, ...m };
      }
      failures = { ...failures, count: 0 };
      await saveFailures();
      // The login itself taking the keys back needs no stamp.
      acting = p.userId === list.acting.userId ? null : { userId: p.userId, name: p.name, department: p.department, staffLevel: p.staffLevel, role: p.role, version: p.version, verifier, at: Date.now() };
      await deps.meta()?.set(KEY_ACTING, acting).catch(() => undefined);
      emit();
      return { ok: true, name: p.name };
    },

    /** The device store was wiped (sign-out, suspension, device removed): forget everything held in memory too. */
    forget() {
      list = null;
      acting = null;
      failures = { count: 0, locked: false, misses: [] };
      loaded = false;
      emit();
    },

    /** Lock the screen again (or sign the offline person out of it). */
    async releaseActing() {
      await load();
      acting = null;
      await deps.meta()?.set(KEY_ACTING, null).catch(() => undefined);
      emit();
    },

    /** The stamp an action made by the person who took the keys offline carries. */
    async actingClaim(clientRef: string): Promise<ActingAsClaim | null> {
      await load();
      if (!acting) return null;
      return { userId: acting.userId, version: acting.version, proof: await proofFor(acting.verifier, `acting:${clientRef}`) };
    },
  };
}

// One vault per hotel in this window, so the lock screen and hmsMutate share it.
const vaults = new Map<string, PinVault>();
export function registerPinVault(slug: string, vault: PinVault | null) {
  if (vault) vaults.set(slug, vault);
  else vaults.delete(slug);
}
export function getPinVault(slug: string): PinVault | null {
  return vaults.get(slug) ?? null;
}

/** The PIN fields screens send. Their values never go into the outbox. */
export const PIN_FIELDS = ["managerPin", "approvalPin"] as const;
