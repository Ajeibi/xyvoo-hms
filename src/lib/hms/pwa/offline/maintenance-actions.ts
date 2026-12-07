import { newClientRef, type EnqueueInput, type OutboxItem, type OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Maintenance actions that can wait on the device (plan section 7). Pure builders, used by the screens through
 * useHmsMutate and tested in Node. Status changes carry an overlay on the "mt-orders" list (offline plan OF-4), so
 * they show at once as "Not synced yet" and stay after a reload.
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
  /** MX-6: put an order being worked on hold, with a reason. */
  hold: "mt-hold",
  complete: "mt-complete",
  note: "mt-note",
  fault: "mt-new-fault",
} as const;

export type MtBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

const base = { maxAgeHours: MT_MAX_AGE_HOURS };
export const mtOrderKey = (workOrderId: string) => `mt-wo:${workOrderId}`;
const endpoint = (id: string) => `/api/hotel/maintenance/work-orders/${id}`;

/** Overlay list the maintenance screens read. */
export const MT_ORDERS = "mt-orders";
const CLOSED = ["completed", "cancelled"] as const;
/** Start, hold and done move an order on in the order they were made; a closed order stays closed (the server decides the rest). */
const statusOverlay = (id: string, patch: Record<string, unknown>): OverlayOp[] => [
  { collection: MT_ORDERS, key: id, op: "patch", patch, unless: { field: "status", values: CLOSED } },
];

export function startAction(id: string, woNumber: string, clientRef = newClientRef()): MtBuilt {
  return {
    ...base,
    clientRef,
    kind: MT_KINDS.start,
    recordKey: mtOrderKey(id),
    endpoint: endpoint(id),
    payload: { action: "start" },
    label: `${woNumber}: start work`,
    overlay: statusOverlay(id, { status: "in_progress" }),
  };
}

export function holdAction(id: string, woNumber: string, holdReason: string, clientRef = newClientRef()): MtBuilt {
  return {
    ...base,
    clientRef,
    kind: MT_KINDS.hold,
    recordKey: mtOrderKey(id),
    endpoint: endpoint(id),
    payload: { action: "hold", holdReason },
    label: `${woNumber}: on hold, ${holdReason.slice(0, 40)}`,
    overlay: statusOverlay(id, { status: "on_hold", holdReason }),
  };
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
    overlay: statusOverlay(id, { status: "completed" }),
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
