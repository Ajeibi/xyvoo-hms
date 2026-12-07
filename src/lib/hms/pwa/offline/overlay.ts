import type { OutboxItem, OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * The pending overlay (offline plan OF-3): a screen's rows from the server, with the changes still waiting in
 * the outbox laid on top, so an offline action shows at once and stays after a reload. The overlay ops live
 * inside the outbox item itself, so the change and how it shows are written to the device in one go.
 *
 * Pending and sending items are laid on with a "Not synced yet" mark. An item that synced while these rows
 * were on screen (`keepSynced`) stays laid on without the mark until fresh rows arrive, so nothing flicks back.
 * Items that need review or failed are left off: the server did not take them.
 */

export type PendingRows<T> = {
  rows: T[];
  /** Keys of rows with a change still waiting to sync. */
  pendingKeys: Set<string>;
};

const LIVE = new Set<OutboxItem["state"]>(["pending", "sending"]);

/** The outbox items to lay on, oldest first. `keepSynced`: synced items seen waiting while these rows were shown. */
export function overlayItems(items: readonly OutboxItem[], keepSynced: ReadonlySet<string>): OutboxItem[] {
  return items
    .filter((i) => i.overlay?.length && (LIVE.has(i.state) || (i.state === "synced" && keepSynced.has(i.clientRef))))
    .sort((a, b) => a.seq - b.seq);
}

function moveForward(current: unknown, next: unknown, order: readonly string[]) {
  const a = order.indexOf(String(current));
  const b = order.indexOf(String(next));
  // Unknown values: take the new one. Known ones only move forward.
  return a === -1 || b === -1 || b > a;
}

export function applyOverlay<T extends object>(
  rows: readonly T[],
  opts: { collection: string; keyOf: (row: T) => string; items: readonly OutboxItem[]; keepSynced?: ReadonlySet<string> },
): PendingRows<T> {
  const list = overlayItems(opts.items, opts.keepSynced ?? new Set());
  const pendingKeys = new Set<string>();
  if (!list.length) return { rows: rows as T[], pendingKeys };

  const byKey = new Map<string, T>();
  const order: string[] = [];
  for (const r of rows) {
    const k = opts.keyOf(r);
    byKey.set(k, r);
    order.push(k);
  }
  const added: string[] = [];

  for (const item of list) {
    const live = LIVE.has(item.state);
    for (const op of item.overlay as OverlayOp[]) {
      if (op.collection !== opts.collection) continue;
      const existing = byKey.get(op.key);
      if (op.op === "remove") {
        if (existing) byKey.delete(op.key);
        continue;
      }
      if (op.op === "add") {
        if (existing) continue; // the server already has it
        byKey.set(op.key, op.row as T);
        added.push(op.key);
        if (live) pendingKeys.add(op.key);
        continue;
      }
      if (!existing) continue;
      if (op.unless && op.unless.values.includes(String((existing as Record<string, unknown>)[op.unless.field]))) continue;
      let patch = op.patch;
      if (op.forward && op.forward.field in patch) {
        const cur = (existing as Record<string, unknown>)[op.forward.field];
        if (!moveForward(cur, patch[op.forward.field], op.forward.order)) {
          const rest = { ...patch };
          delete rest[op.forward.field];
          patch = rest;
        }
      }
      if (!Object.keys(patch).length) continue;
      byKey.set(op.key, { ...existing, ...patch });
      if (live) pendingKeys.add(op.key);
    }
  }

  const out: T[] = [];
  for (const k of added.reverse()) {
    const r = byKey.get(k);
    if (r && !order.includes(k)) out.push(r);
  }
  for (const k of order) {
    const r = byKey.get(k);
    if (r) out.push(r);
  }
  return { rows: out, pendingKeys };
}

/** clientRefs of items still waiting (pending or sending). */
export function liveRefs(items: readonly OutboxItem[]): Set<string> {
  const s = new Set<string>();
  for (const i of items) if (LIVE.has(i.state) && i.overlay?.length) s.add(i.clientRef);
  return s;
}
