import {
  CLOCK_TOLERANCE_MS,
  DEFAULT_MAX_ACTION_AGE_HOURS,
  HMS_APP_VERSION,
  OUTBOX_FORMAT,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
} from "@/lib/hms/pwa/offline/constants";

/*
 * The outbox: actions taken offline wait here and are sent, in order, when the connection returns.
 * Everything in this file is plain logic with no browser APIs, so it can be tested in Node.
 * Every write goes through hmsMutate (offline plan OF-3), which queues here when the server can't be reached.
 * A queued item can carry overlay ops: how the screen shows the change until it syncs (see overlay.ts).
 * Money and room actions join step by step (OF-6, OF-7); until then their screens don't queue them.
 */

/** How a queued change shows on screen until it syncs. `collection` names a list (e.g. "hk-tasks"), `key` a row in it. */
export type OverlayOp =
  | {
      collection: string;
      key: string;
      op: "patch";
      patch: Record<string, unknown>;
      /** Only move `field` forward along `order`, so a later state the screen already shows is never undone. */
      forward?: { field: string; order: readonly string[] };
      /** Leave the whole patch off while `field` is one of `values` (a closed order stays closed). */
      unless?: { field: string; values: readonly string[] };
    }
  | { collection: string; key: string; op: "add"; row: Record<string, unknown> }
  | { collection: string; key: string; op: "remove" };

export type OutboxState = "pending" | "sending" | "synced" | "needs-review" | "failed";

export type OutboxMethod = "POST" | "PATCH" | "PUT" | "DELETE";
const METHODS: readonly OutboxMethod[] = ["POST", "PATCH", "PUT", "DELETE"];

export type OutboxItem = {
  format: number;
  /** The action's own reference. Sent with the action; the server uses it to ignore a second send. */
  clientRef: string;
  /** Only sent while this same user is signed in. */
  userId: string;
  slug: string;
  /** App/department that made it, e.g. "housekeeping". */
  dept: string;
  /** Action type, e.g. "shift-note". Used for per-action age limits and the server's audit line. */
  kind: string;
  /** Actions on the same record replay in the order they were made; different records go in parallel. */
  recordKey: string;
  endpoint: string;
  /** How it is sent. Always written from format 2; missing in an older item means POST. */
  method?: OutboxMethod;
  /** The app build that made it (format 2 on). */
  appVersion?: number;
  payload: Record<string, unknown>;
  /** Plain words for lists, e.g. "Note: Lift 2 is out". */
  label: string;
  /** Device time when made (ms since epoch). */
  createdAt: number;
  /** Server minus device clock at that time (ms), null if never in contact. */
  createdOffsetMs: number | null;
  /** Order made, for replay (strictly increasing per device). */
  seq: number;
  state: OutboxState;
  attempts: number;
  /** Plain message for needs-review and failed, or why it is waiting. */
  message: string | null;
  nextAttemptAt: number;
  syncedAt: number | null;
  /** Refused by the server when older than this (hours). */
  maxAgeHours: number;
  /** How the change shows on screen until it syncs. Stored with the item, so it survives a reload. */
  overlay?: OverlayOp[];
  /** The server's answer once synced: ok, duplicate, adjusted or needs_attention. */
  outcome?: string | null;
};

export type EnqueueInput = {
  userId: string;
  slug: string;
  dept: string;
  kind: string;
  recordKey?: string;
  endpoint: string;
  method?: OutboxMethod;
  payload: Record<string, unknown>;
  label: string;
  maxAgeHours?: number;
  clientRef?: string;
  overlay?: OverlayOp[];
};

export function newClientRef(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${hex()}${hex()}-${hex()}-${hex()}-${hex()}-${hex()}${hex()}${hex()}`;
}

export function createItem(input: EnqueueInput, ctx: { now: number; offsetMs: number | null; seq: number }): OutboxItem {
  const clientRef = input.clientRef ?? newClientRef();
  return {
    format: OUTBOX_FORMAT,
    clientRef,
    userId: input.userId,
    slug: input.slug,
    dept: input.dept,
    kind: input.kind,
    recordKey: input.recordKey ?? clientRef,
    endpoint: input.endpoint,
    method: input.method ?? "POST",
    appVersion: HMS_APP_VERSION,
    payload: input.payload,
    label: input.label,
    createdAt: ctx.now,
    createdOffsetMs: ctx.offsetMs,
    seq: ctx.seq,
    state: "pending",
    attempts: 0,
    message: null,
    nextAttemptAt: 0,
    syncedAt: null,
    maxAgeHours: input.maxAgeHours ?? DEFAULT_MAX_ACTION_AGE_HOURS,
    ...(input.overlay?.length ? { overlay: input.overlay } : {}),
  };
}

/**
 * Brings an item written by any older version up to the current shape. Returns null for junk.
 * v0 was the first draft shape: { ref, orderedAt, payload, label, attempts, problem } (like the F&B ticket).
 */
export function migrateOutboxItem(raw: unknown, fallback: { userId: string; slug: string; dept: string; seq: number }): OutboxItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.format === OUTBOX_FORMAT && typeof r.clientRef === "string") return r as unknown as OutboxItem;
  if (typeof r.format === "number" && r.format > OUTBOX_FORMAT) return null; // written by a newer version: leave it alone
  // Format 1 (OF-1..OF-10): the same item, with the method left out for POST and no app version.
  if (r.format === 1 && typeof r.clientRef === "string" && typeof r.endpoint === "string") {
    const method = METHODS.includes(r.method as OutboxMethod) ? (r.method as OutboxMethod) : "POST";
    return { ...(r as unknown as OutboxItem), format: OUTBOX_FORMAT, method, appVersion: typeof r.appVersion === "number" ? r.appVersion : 1 };
  }
  const clientRef = typeof r.clientRef === "string" ? r.clientRef : typeof r.ref === "string" ? r.ref : null;
  if (!clientRef || typeof r.endpoint !== "string") return null;
  const createdAt = typeof r.createdAt === "number" ? r.createdAt : typeof r.orderedAt === "string" ? Date.parse(r.orderedAt) || Date.now() : Date.now();
  const problem = typeof r.problem === "string" ? r.problem : typeof r.message === "string" ? r.message : null;
  return {
    format: OUTBOX_FORMAT,
    clientRef,
    userId: typeof r.userId === "string" ? r.userId : fallback.userId,
    slug: typeof r.slug === "string" ? r.slug : fallback.slug,
    dept: typeof r.dept === "string" ? r.dept : fallback.dept,
    kind: typeof r.kind === "string" ? r.kind : "unknown",
    recordKey: typeof r.recordKey === "string" ? r.recordKey : clientRef,
    endpoint: r.endpoint,
    method: "POST",
    appVersion: 0,
    payload: r.payload && typeof r.payload === "object" ? (r.payload as Record<string, unknown>) : {},
    label: typeof r.label === "string" ? r.label : "Saved action",
    createdAt,
    createdOffsetMs: typeof r.createdOffsetMs === "number" ? r.createdOffsetMs : null,
    seq: typeof r.seq === "number" ? r.seq : fallback.seq,
    state: (["pending", "sending", "synced", "needs-review", "failed"] as const).includes(r.state as OutboxState)
      ? (r.state as OutboxState)
      : problem
        ? "failed"
        : "pending",
    attempts: typeof r.attempts === "number" ? r.attempts : 0,
    message: problem,
    nextAttemptAt: 0,
    syncedAt: typeof r.syncedAt === "number" ? r.syncedAt : null,
    maxAgeHours: typeof r.maxAgeHours === "number" ? r.maxAgeHours : DEFAULT_MAX_ACTION_AGE_HOURS,
  };
}

/** When the action was made, in the server's time: device time plus the offset known then. */
export function serverTimeOf(item: Pick<OutboxItem, "createdAt" | "createdOffsetMs">) {
  return item.createdAt + (item.createdOffsetMs ?? 0);
}

/** How far the device clock was from the server's when the action was made (ms), 0 if unknown. */
export function clockSkewOf(item: Pick<OutboxItem, "createdOffsetMs">) {
  return item.createdOffsetMs ?? 0;
}

export const clockIsOff = (offsetMs: number | null) => offsetMs !== null && Math.abs(offsetMs) > CLOCK_TOLERANCE_MS;

/** True when the action is too old for the server to take (judged on server time). */
export function isTooOld(item: Pick<OutboxItem, "createdAt" | "createdOffsetMs" | "maxAgeHours">, nowDevice: number, currentOffsetMs: number | null) {
  const nowServer = nowDevice + (currentOffsetMs ?? 0);
  return nowServer - serverTimeOf(item) > item.maxAgeHours * 3_600_000;
}

/** The JSON sent to the endpoint: the payload plus the fields every queueable endpoint understands. */
export function buildBody(item: OutboxItem) {
  return {
    ...item.payload,
    slug: item.slug,
    clientRef: item.clientRef,
    offlineAt: new Date(serverTimeOf(item)).toISOString(),
    clockSkewMs: clockSkewOf(item),
    // The real path, so a change the server files in "Needs attention" can be sent again from there.
    sentTo: item.endpoint,
  };
}

export type SendResult = {
  networkError: boolean;
  status?: number;
  body?: { error?: string; code?: string; duplicate?: boolean; outcome?: string; message?: string } | null;
};

export type Outcome =
  /** Saved. `note` holds the server's plain words when it accepted with a change or flagged it for a person. */
  | { kind: "synced"; duplicate: boolean; outcome: string; note: string | null }
  | { kind: "retry"; message: string; countAttempt: boolean }
  | { kind: "review"; message: string }
  | { kind: "failed"; message: string };

const TOO_OLD_MESSAGE = "This was saved too long ago to send now. Check it is still needed, then do it again.";

/**
 * What to do after a send. No answer or a server hiccup: try again later. Signed out or screen locked:
 * wait for the person. A conflict (the server's record has moved on) or too old: a person must decide.
 * Any other refusal: failed, with the server's words.
 */
export function classifyResult(result: SendResult): Outcome {
  if (result.networkError) return { kind: "retry", message: "No connection. It will be sent when you are back online.", countAttempt: true };
  const status = result.status ?? 0;
  const body = result.body ?? null;
  if (status >= 200 && status < 300) {
    const duplicate = body?.duplicate === true;
    const outcome = typeof body?.outcome === "string" && body.outcome !== "duplicate" ? body.outcome : "ok";
    const flagged = outcome === "adjusted" || outcome === "needs_attention";
    return { kind: "synced", duplicate, outcome: duplicate && !flagged ? "duplicate" : outcome, note: flagged && typeof body?.message === "string" ? body.message : null };
  }
  if (status === 401) return { kind: "retry", message: "Sign in again to send this.", countAttempt: false };
  if (status === 423) return { kind: "retry", message: "The screen is locked. Enter your PIN to send this.", countAttempt: false };
  if (status === 408 || status === 429 || status >= 500) {
    return { kind: "retry", message: "The server did not answer. It will try again shortly.", countAttempt: true };
  }
  if (body?.code === "too_old") return { kind: "review", message: body.error || TOO_OLD_MESSAGE };
  if (status === 409 || body?.code === "conflict") {
    return { kind: "review", message: body?.error || "Someone changed this in the meantime, so it was not applied. Look at it and decide." };
  }
  return { kind: "failed", message: body?.error || "The server refused this action." };
}

export function backoffMs(attempts: number) {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
}

/**
 * The items that can be sent now, grouped per record in the order they were made. A record whose earlier
 * action needs review or failed holds its later actions back, so nothing is applied out of order.
 * `force` (Sync now) ignores the retry delay.
 */
export function plan(items: OutboxItem[], userId: string, now: number, force = false): OutboxItem[][] {
  const groups = new Map<string, OutboxItem[]>();
  for (const item of [...items].sort((a, b) => a.seq - b.seq)) {
    if (item.userId !== userId || item.state === "synced") continue;
    const list = groups.get(item.recordKey) ?? [];
    list.push(item);
    groups.set(item.recordKey, list);
  }
  const runnable: OutboxItem[][] = [];
  for (const list of groups.values()) {
    const run: OutboxItem[] = [];
    for (const item of list) {
      if (item.state === "needs-review" || item.state === "failed") break;
      if (!force && item.nextAttemptAt > now) break;
      run.push(item);
    }
    if (run.length) runnable.push(run);
  }
  return runnable;
}

export type Counts = { pending: number; sending: number; review: number; failed: number; total: number };

export function countItems(items: OutboxItem[]): Counts {
  const c = { pending: 0, sending: 0, review: 0, failed: 0, total: 0 };
  for (const i of items) {
    if (i.state === "pending") c.pending++;
    else if (i.state === "sending") c.sending++;
    else if (i.state === "needs-review") c.review++;
    else if (i.state === "failed") c.failed++;
  }
  c.total = c.pending + c.sending + c.review + c.failed;
  return c;
}
