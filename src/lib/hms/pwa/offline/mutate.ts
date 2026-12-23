import { newClientRef, type EnqueueInput, type OutboxMethod, type OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";
import { PIN_FIELDS, type PinVault } from "@/lib/hms/pwa/offline/offline-pins";

/*
 * hmsMutate (offline plan OF-3): the one way an HMS screen writes. Online, the write goes straight to the
 * server with its own reference (clientRef), the device id and the version of the record it was based on,
 * so a send that gets cut off and is repeated can never be applied twice. With no connection, a timeout,
 * a sign-out, a locked screen or a server hiccup, it is saved in the outbox (with how it should show on
 * screen) and sent later. A save that is only slow is not a lost connection: after a few seconds the screen
 * says it is still saving, and the save is given much longer before it goes to the outbox. Plain logic: the browser bits come in through `deps`, so it can be tested in Node.
 */

export type MutateSpec = {
  endpoint: string;
  /** Any method can wait in the outbox (OF-9: HR and settings screens send PATCH). */
  method?: OutboxMethod;
  payload: Record<string, unknown>;
  /** Action type, e.g. "hk-task-advance". */
  kind: string;
  /** Plain words for the outbox list, e.g. "Room 104: cleaning started". */
  label: string;
  /** Changes to the same record are sent in the order they were made. */
  recordKey?: string;
  /** The record's version (usually its updated_at) when the person acted, so the server can spot a clash. */
  baseVersion?: string | null;
  /** How the change shows on screen until it syncs. */
  overlay?: OverlayOp[];
  maxAgeHours?: number;
  clientRef?: string;
  /** "never": the action must reach the server now (it is refused offline rather than queued). */
  offline?: "queue" | "never";
  timeoutMs?: number;
};

export type MutateResult =
  /** The server took it. `outcome` is ok, duplicate, adjusted or needs_attention; `message` explains the last two. */
  | { kind: "saved"; outcome: string; message: string | null; data: Record<string, unknown> }
  /** Saved on this device; it is sent when the connection is back. */
  | { kind: "queued"; clientRef: string }
  /** Refused with plain words (not allowed, not found, a clash, too old). */
  | { kind: "refused"; message: string; code: string | null; status: number; /** The server's whole answer, when there was one. */ data?: Record<string, unknown> };

export type MutateDeps = {
  slug: string;
  online: boolean;
  deviceId: string | null;
  fetch: typeof fetch;
  /** Saves the action in the outbox. Missing when this window has no device storage. */
  enqueue?: (input: Omit<EnqueueInput, "userId" | "slug" | "dept">) => Promise<unknown>;
  /** Called after the server took a write (so the screen on show is saved again for offline use). */
  onSaved?: () => void;
  /** The save is taking long but may still land. Returns what to run when it ends; `gaveUp` when no answer came in time. */
  onSlow?: () => (gaveUp: boolean) => void;
  /** Offline PINs (OF-8): checks a PIN on the device, and stamps actions of whoever took the keys offline. */
  pins?: Pick<PinVault, "approve" | "actingClaim"> | null;
};

/** After this long the screen says "Still saving". */
export const MUTATE_SLOW_MS = 8000;
/** After this long it goes to the outbox. Kept well under the server's two-minute claim, so a resend can't run beside it. */
export const MUTATE_TIMEOUT_MS = 45_000;

const NO_STORE = "There is no connection and this browser window can't save it for later. Try again when you are back online.";
const MUST_BE_ONLINE = "This needs a connection. Try again when you are back online.";

const shouldQueue = (status: number) => status === 401 || status === 423 || status === 408 || status === 429 || status >= 500;

export async function hmsMutate(spec: MutateSpec, deps: MutateDeps): Promise<MutateResult> {
  const clientRef = spec.clientRef ?? newClientRef();
  const method = spec.method ?? "POST";
  const canQueue = spec.offline !== "never";
  // Kept inside the payload so a later resend from the outbox carries them too.
  // Someone took the keys on this screen while offline: their actions say so, with a proof of their PIN.
  const actingAs = deps.pins ? await deps.pins.actingClaim(clientRef).catch(() => null) : null;
  const payload: Record<string, unknown> = {
    ...spec.payload,
    ...(deps.deviceId ? { deviceId: deps.deviceId } : {}),
    ...(spec.baseVersion ? { baseVersion: spec.baseVersion } : {}),
    ...(actingAs ? { actingAs } : {}),
  };

  const queue = async (why: string): Promise<MutateResult> => {
    if (!canQueue) return { kind: "refused", message: why, code: "offline", status: 0 };
    if (!deps.enqueue) return { kind: "refused", message: NO_STORE, code: "offline", status: 0 };
    // A PIN never goes into the outbox (OF-8). It is checked here, and the action carries a proof instead.
    const saved: Record<string, unknown> = { ...payload };
    const pin = PIN_FIELDS.map((f) => saved[f]).find((v): v is string => typeof v === "string" && v.trim().length > 0);
    for (const f of PIN_FIELDS) delete saved[f];
    if (pin) {
      if (!deps.pins) return { kind: "refused", message: "A PIN can't be checked offline in this window. Try again when you are back online.", code: "offline_pin", status: 0 };
      const check = await deps.pins.approve(pin, clientRef);
      if (!check.ok) return { kind: "refused", message: check.message, code: check.code, status: 0 };
      saved.offlinePin = check.claim;
    }
    try {
      await deps.enqueue({
        clientRef,
        kind: spec.kind,
        label: spec.label,
        endpoint: spec.endpoint,
        method,
        payload: saved,
        recordKey: spec.recordKey,
        maxAgeHours: spec.maxAgeHours,
        overlay: spec.overlay,
      });
      return { kind: "queued", clientRef };
    } catch (e) {
      return { kind: "refused", message: e instanceof Error ? e.message : "Could not save this on the device.", code: "offline", status: 0 };
    }
  };

  if (!deps.online) return queue(MUST_BE_ONLINE);

  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), spec.timeoutMs ?? MUTATE_TIMEOUT_MS) : null;
  let endSlow: ((gaveUp: boolean) => void) | null = null;
  const slowTimer = deps.onSlow ? setTimeout(() => (endSlow = deps.onSlow?.() ?? null), MUTATE_SLOW_MS) : null;
  let res: Response;
  try {
    res = await deps.fetch(spec.endpoint, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, slug: deps.slug, clientRef, sentTo: spec.endpoint }),
      credentials: "same-origin",
      cache: "no-store",
      signal: ctrl?.signal,
    });
  } catch {
    // No answer: it may or may not have reached the server. Queued with the same clientRef, so a second
    // arrival is answered with the first result rather than done twice.
    return queue(MUST_BE_ONLINE);
  } finally {
    if (timer) clearTimeout(timer);
    if (slowTimer) clearTimeout(slowTimer);
    (endSlow as ((gaveUp: boolean) => void) | null)?.(ctrl?.signal.aborted ?? false);
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    deps.onSaved?.();
    const outcome = data.duplicate === true && typeof data.outcome !== "string" ? "duplicate" : typeof data.outcome === "string" ? data.outcome : "ok";
    return { kind: "saved", outcome, message: typeof data.message === "string" ? data.message : null, data };
  }
  if (shouldQueue(res.status)) return queue(MUST_BE_ONLINE);
  return {
    kind: "refused",
    message: typeof data.error === "string" ? data.error : "That didn't work. Try again.",
    code: typeof data.code === "string" ? data.code : null,
    status: res.status,
    data,
  };
}

/**
 * Puts a write's answer into plain words for screens with a notice line: `notice` when it was taken or kept on
 * the device, `error` when it was refused. An adjusted or needs-attention answer keeps the server's own words.
 */
export function describeMutate(r: MutateResult, done: string): { ok: boolean; notice: string; error: string } {
  if (r.kind === "saved") {
    if ((r.outcome === "adjusted" || r.outcome === "needs_attention") && r.message) return { ok: true, notice: "", error: r.message };
    return { ok: true, notice: done, error: "" };
  }
  if (r.kind === "queued") return { ok: true, notice: `${done} Kept on this device. It will be sent when the connection is back.`, error: "" };
  return { ok: false, notice: "", error: r.code === "conflict" ? `Someone else got there first. ${r.message}` : r.message };
}
