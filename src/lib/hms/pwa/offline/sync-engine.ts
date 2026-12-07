import {
  backoffMs,
  buildBody,
  classifyResult,
  countItems,
  createItem,
  isTooOld,
  plan,
  type Counts,
  type EnqueueInput,
  type OutboxItem,
  type SendResult,
} from "@/lib/hms/pwa/offline/outbox-core";

/** Where the outbox lives: IndexedDB in the browser, a Map in tests. */
export interface OutboxStorage {
  list(): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  delete(clientRef: string): Promise<void>;
  clear(): Promise<void>;
}

export type SyncEngineOptions = {
  storage: OutboxStorage;
  userId: string;
  /** Posts one action's JSON body to its endpoint. Never throws: a network failure is `networkError: true`. */
  send: (item: OutboxItem, body: ReturnType<typeof buildBody>) => Promise<SendResult>;
  now?: () => number;
  /** Server minus device clock (ms) from the last contact, null if never. */
  getOffsetMs?: () => number | null;
  onChange?: () => void;
};

export type FlushSummary = { sent: number; duplicates: number; review: number; failed: number; waiting: number };

/** Synced items are kept this long so the person can see them go, then dropped (ms). */
const KEEP_SYNCED_MS = 60 * 60_000;

export function createSyncEngine(opts: SyncEngineOptions) {
  const now = opts.now ?? (() => Date.now());
  const offset = () => opts.getOffsetMs?.() ?? null;
  const changed = () => opts.onChange?.();
  let running: Promise<FlushSummary> | null = null;
  let seqCounter = 0;

  async function nextSeq() {
    const items = await opts.storage.list();
    seqCounter = Math.max(seqCounter, ...items.map((i) => i.seq), 0) + 1;
    return seqCounter;
  }

  async function enqueue(input: EnqueueInput): Promise<OutboxItem> {
    if (input.userId !== opts.userId) throw new Error("Queued actions belong to the signed-in user.");
    const existing = input.clientRef ? (await opts.storage.list()).find((i) => i.clientRef === input.clientRef) : undefined;
    if (existing) return existing;
    const item = createItem(input, { now: now(), offsetMs: offset(), seq: await nextSeq() });
    await opts.storage.put(item);
    changed();
    return item;
  }

  async function sendOne(item: OutboxItem, summary: FlushSummary): Promise<"continue" | "stop"> {
    if (isTooOld(item, now(), offset())) {
      await opts.storage.put({
        ...item,
        state: "needs-review",
        message: `This was saved more than ${item.maxAgeHours} hours ago, so it can't be sent now. Check it is still needed, then do it again.`,
      });
      summary.review++;
      changed();
      return "stop";
    }
    await opts.storage.put({ ...item, state: "sending", attempts: item.attempts + 1 });
    changed();
    let result: SendResult;
    try {
      result = await opts.send(item, buildBody(item));
    } catch {
      result = { networkError: true };
    }
    const outcome = classifyResult(result);
    if (outcome.kind === "synced") {
      await opts.storage.put({ ...item, state: "synced", syncedAt: now(), message: outcome.note, outcome: outcome.outcome, attempts: item.attempts + 1 });
      if (outcome.duplicate) summary.duplicates++;
      else summary.sent++;
      changed();
      return "continue";
    }
    if (outcome.kind === "retry") {
      const attempts = outcome.countAttempt ? item.attempts + 1 : item.attempts;
      await opts.storage.put({
        ...item,
        state: "pending",
        attempts,
        message: outcome.message,
        nextAttemptAt: now() + (outcome.countAttempt ? backoffMs(attempts) : 15_000),
      });
      summary.waiting++;
      changed();
      return "stop";
    }
    await opts.storage.put({
      ...item,
      state: outcome.kind === "review" ? "needs-review" : "failed",
      attempts: item.attempts + 1,
      message: outcome.message,
    });
    if (outcome.kind === "review") summary.review++;
    else summary.failed++;
    changed();
    return "stop";
  }

  /** Sends everything that is due. Two calls at once share one run, so nothing is sent twice. */
  function flush(force = false): Promise<FlushSummary> {
    if (running) return running;
    running = (async () => {
      const summary: FlushSummary = { sent: 0, duplicates: 0, review: 0, failed: 0, waiting: 0 };
      try {
        // Anything left "sending" by a closed tab goes back to pending (the server ignores a second send).
        const all = await opts.storage.list();
        for (const i of all) if (i.state === "sending") await opts.storage.put({ ...i, state: "pending" });
        const items = await opts.storage.list();
        await Promise.all(
          plan(items, opts.userId, now(), force).map(async (run) => {
            for (const item of run) {
              if ((await sendOne(item, summary)) === "stop") break;
            }
          }),
        );
        for (const i of await opts.storage.list()) {
          if (i.state === "synced" && i.syncedAt !== null && now() - i.syncedAt > KEEP_SYNCED_MS) await opts.storage.delete(i.clientRef);
        }
      } finally {
        running = null;
        changed();
      }
      return summary;
    })();
    return running;
  }

  /** Puts a needs-review or failed action back in line to be sent again as it is. */
  async function retry(clientRef: string) {
    const item = (await opts.storage.list()).find((i) => i.clientRef === clientRef && i.userId === opts.userId);
    if (!item || item.state === "synced") return;
    await opts.storage.put({ ...item, state: "pending", message: null, nextAttemptAt: 0 });
    changed();
  }

  /** Drops the person's own action. Never touches another user's. */
  async function discard(clientRef: string) {
    const item = (await opts.storage.list()).find((i) => i.clientRef === clientRef);
    if (!item || item.userId !== opts.userId) return false;
    await opts.storage.delete(clientRef);
    changed();
    return true;
  }

  async function list() {
    return (await opts.storage.list()).filter((i) => i.userId === opts.userId).sort((a, b) => a.seq - b.seq);
  }

  async function counts(): Promise<Counts> {
    return countItems(await list());
  }

  return { enqueue, flush, retry, discard, list, counts };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;

/** In-memory storage for tests and for browsers with no IndexedDB. */
export function memoryOutboxStorage(): OutboxStorage {
  const map = new Map<string, OutboxItem>();
  return {
    async list() {
      return [...map.values()].map((i) => ({ ...i }));
    },
    async put(item) {
      map.set(item.clientRef, { ...item });
    },
    async delete(ref) {
      map.delete(ref);
    },
    async clear() {
      map.clear();
    },
  };
}
