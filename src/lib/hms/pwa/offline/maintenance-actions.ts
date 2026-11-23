import { newClientRef, type EnqueueInput, type OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Maintenance actions that can wait on the device (plan section 7). Pure builders, so the same shapes
 * are used by the pages, tested in Node, and copied (by hand) into public/hms-offline-shell.js.
 * Never queued: assigning to others, priority, room blocks, parts (they take stock and book a cost).
 */

export const MT_APP = "maintenance";
export const MT_SNAPSHOT_ORDERS = "maintenance:orders";
/** Saved copies live this long on the device (ms). */
export const MT_SNAPSHOT_TTL_MS = 12 * 3_600_000;
/** Matches MT_MAX_ACTION_AGE_HOURS on the server. */
export const MT_MAX_AGE_HOURS = 24;

export const MT_KINDS = {
  start: "mt-start",
  complete: "mt-complete",
  note: "mt-note",
  fault: "mt-new-fault",
} as const;

export type MtBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

const base = { maxAgeHours: MT_MAX_AGE_HOURS };
export const mtOrderKey = (workOrderId: string) => `mt-wo:${workOrderId}`;
const endpoint = (id: string) => `/api/hotel/maintenance/work-orders/${id}`;

export function startAction(id: string, woNumber: string, clientRef = newClientRef()): MtBuilt {
  return { ...base, clientRef, kind: MT_KINDS.start, recordKey: mtOrderKey(id), endpoint: endpoint(id), payload: { action: "start" }, label: `${woNumber}: start work` };
}

export function completeAction(
  id: string,
  woNumber: string,
  resolutionNotes: string,
  labourMinutes: number | undefined,
  photos: string[] = [],
  clientRef = newClientRef(),
): MtBuilt {
  return {
    ...base,
    clientRef,
    kind: MT_KINDS.complete,
    recordKey: mtOrderKey(id),
    endpoint: endpoint(id),
    payload: { action: "complete", resolutionNotes, labourMinutes, photos: photos.length ? photos : undefined },
    label: `${woNumber}: mark done`,
  };
}

export function noteAction(id: string, woNumber: string, text: string, photos: string[] = [], clientRef = newClientRef()): MtBuilt {
  return {
    ...base,
    clientRef,
    kind: MT_KINDS.note,
    recordKey: mtOrderKey(id),
    endpoint: endpoint(id),
    payload: { action: "comment", text: text || undefined, photos: photos.length ? photos : undefined },
    label: `${woNumber}: ${photos.length && !text ? "photo" : "note"}${text ? `, ${text.slice(0, 40)}` : ""}`,
  };
}

export function faultAction(payload: Record<string, unknown>, where: string, clientRef = newClientRef()): MtBuilt {
  return {
    ...base,
    clientRef,
    kind: MT_KINDS.fault,
    recordKey: clientRef,
    endpoint: "/api/hotel/maintenance/work-orders",
    payload: { ...payload, source: "staff" },
    label: `New fault, ${where}: ${String(payload.title ?? "").slice(0, 40)}`,
  };
}

const RANK: Record<string, number> = { open: 0, assigned: 0, in_progress: 1, completed: 2 };

/**
 * The status an order should show now: the server's status, moved forward by actions still waiting to be sent.
 * Items that need review or failed are ignored (the server's answer is the truth for those).
 */
export function overlayStatus(
  id: string,
  serverStatus: string,
  items: Pick<OutboxItem, "recordKey" | "state" | "payload" | "kind">[],
): { status: string; notSent: boolean } {
  let status = serverStatus;
  let notSent = false;
  for (const item of items) {
    if (item.recordKey !== mtOrderKey(id)) continue;
    if (item.state !== "pending" && item.state !== "sending") continue;
    notSent = true;
    const to = item.kind === MT_KINDS.start ? "in_progress" : item.kind === MT_KINDS.complete ? "completed" : null;
    if (to && (RANK[to] ?? -1) > (RANK[status] ?? -1)) status = to;
  }
  return { status, notSent };
}

/** Notes waiting to be sent for one order (shown under Activity as "Not sent yet"). */
export function queuedNotes(id: string, items: Pick<OutboxItem, "recordKey" | "state" | "payload" | "kind" | "clientRef" | "createdAt">[]) {
  return items
    .filter((i) => i.recordKey === mtOrderKey(id) && i.kind === MT_KINDS.note && (i.state === "pending" || i.state === "sending"))
    .map((i) => ({ clientRef: i.clientRef, text: String((i.payload as { text?: unknown }).text ?? "Photo"), at: i.createdAt }));
}

/** New faults logged on this device and not sent yet. */
export function queuedFaults(items: Pick<OutboxItem, "kind" | "state" | "payload" | "clientRef" | "createdAt" | "label">[]) {
  return items.filter((i) => i.kind === MT_KINDS.fault && (i.state === "pending" || i.state === "sending"));
}
