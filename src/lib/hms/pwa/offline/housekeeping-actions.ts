import { newClientRef, type EnqueueInput, type OutboxItem, type OverlayOp } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Housekeeping actions that can wait on the device (PWA plan section 7). Pure builders, used by the screens
 * through useHmsMutate and tested in Node. Each one also says how it shows on screen until it syncs
 * (overlay ops on the "hk-tasks" and "hk-guest-requests" lists; offline plan OF-3).
 * Inspections and supervisor assignments are not here on purpose: they stay online only.
 */

export const HK_APP = "housekeeping";
export const HK_SNAPSHOT_TASKS = "housekeeping:my-tasks";
export const HK_SNAPSHOT_ROOMS = "housekeeping:rooms";
/** Saved copies of the task list live this long on the device (ms). */
export const HK_SNAPSHOT_TTL_MS = 12 * 3_600_000;
/** Matches HK_MAX_ACTION_AGE_HOURS on the server. */
export const HK_MAX_AGE_HOURS = 24;

export const HK_KINDS = {
  advance: "hk-task-advance",
  complete: "hk-task-complete",
  raise: "hk-task-raise",
  guestDone: "hk-guest-request-done",
  guestLog: "hk-guest-request-log",
  issue: "hk-report-issue",
  lostFound: "hk-lost-found",
} as const;

export type HkBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

const base = { maxAgeHours: HK_MAX_AGE_HOURS };
export const hkTaskKey = (taskId: string) => `hk-task:${taskId}`;

/** Overlay lists the housekeeping screens read. */
export const HK_TASKS = "hk-tasks";
export const HK_GUEST_REQUESTS = "hk-guest-requests";
/** A task only moves forward along this order (offline plan section 6). */
export const HK_TASK_ORDER = ["dirty", "cleaning_in_progress", "cleaned", "inspected", "ready"] as const;

const statusOverlay = (taskId: string, status: string): OverlayOp[] => [
  { collection: HK_TASKS, key: taskId, op: "patch", patch: { status }, forward: { field: "status", order: HK_TASK_ORDER } },
];

export function advanceAction(taskId: string, roomCode: string, status: "cleaning_in_progress" | "cleaned", clientRef = newClientRef()): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.advance,
    recordKey: hkTaskKey(taskId),
    endpoint: `/api/hotel/housekeeping/tasks/${taskId}`,
    payload: { status },
    label: `Room ${roomCode}: ${status === "cleaned" ? "mark cleaned" : "start cleaning"}`,
    overlay: statusOverlay(taskId, status),
  };
}

export function completeAction(
  taskId: string,
  roomCode: string,
  lines: { itemId: string; qty: number }[],
  missingLines: { itemId: string; qty: number }[],
  clientRef = newClientRef(),
): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.complete,
    recordKey: hkTaskKey(taskId),
    endpoint: `/api/hotel/housekeeping/tasks/${taskId}/complete`,
    payload: { status: "cleaned", lines, missingLines },
    label: `Room ${roomCode}: mark cleaned`,
    overlay: statusOverlay(taskId, "cleaned"),
  };
}

export function raiseAction(roomCode: string, payload: Record<string, unknown>, clientRef = newClientRef()): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.raise,
    recordKey: `hk-room:${roomCode}`,
    endpoint: "/api/hotel/housekeeping/tasks",
    payload: { ...payload, roomCode },
    label: `Room ${roomCode}: mark dirty / raise task`,
  };
}

export function guestDoneAction(requestId: string, label: string, clientRef = newClientRef()): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.guestDone,
    recordKey: `hk-request:${requestId}`,
    endpoint: `/api/hotel/housekeeping/guest-requests/${requestId}/complete`,
    payload: {},
    label: `Guest request done: ${label}`,
    overlay: [{ collection: HK_GUEST_REQUESTS, key: requestId, op: "remove" }],
  };
}

export function guestLogAction(roomCode: string, requestType: string, details: string, clientRef = newClientRef()): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.guestLog,
    recordKey: clientRef,
    endpoint: "/api/hotel/housekeeping/guest-requests",
    payload: { roomCode, requestType, details: details || undefined },
    label: `Room ${roomCode}: guest asked for ${requestType}`,
  };
}

export function issueAction(
  roomCode: string,
  title: string,
  details: string,
  priority: "low" | "normal" | "high" | "urgent",
  photos: string[],
  clientRef = newClientRef(),
): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.issue,
    recordKey: clientRef,
    endpoint: "/api/hotel/housekeeping/issues",
    payload: { roomCode, title, details: details || undefined, priority, photos: photos.length ? photos : undefined },
    label: `Room ${roomCode}: issue, ${title}`,
  };
}

export function lostFoundAction(roomCode: string, description: string, photos: string[], clientRef = newClientRef()): HkBuilt {
  return {
    ...base,
    clientRef,
    kind: HK_KINDS.lostFound,
    recordKey: clientRef,
    endpoint: "/api/hotel/housekeeping/lost-found",
    payload: { roomCode: roomCode || undefined, description, photos: photos.length ? photos : undefined },
    label: `Lost & found${roomCode ? ` room ${roomCode}` : ""}: ${description.slice(0, 40)}`,
  };
}

const RANK: Record<string, number> = { dirty: 0, cleaning_in_progress: 1, cleaned: 2 };

/**
 * Old (pre OF-3) way to show waiting changes. No screen uses it now (they use useWithPending); removed in OF-4.
 * The status a task should show now: the server's status, moved forward by actions still waiting to be sent.
 * Items that need review or failed are ignored (the server's answer is the truth for those).
 */
export function overlayStatus(taskId: string, serverStatus: string, items: Pick<OutboxItem, "recordKey" | "state" | "payload" | "kind">[]): { status: string; notSent: boolean } {
  let status = serverStatus;
  let notSent = false;
  for (const item of items) {
    if (item.recordKey !== hkTaskKey(taskId)) continue;
    if (item.state !== "pending" && item.state !== "sending") continue;
    const to = String((item.payload as { status?: unknown }).status ?? "");
    if (to in RANK && (RANK[to] ?? -1) > (RANK[status] ?? -1)) status = to;
    notSent = true;
  }
  return { status, notSent };
}

/** Guest requests marked done on this device but not sent yet. */
export function queuedGuestDoneIds(items: Pick<OutboxItem, "kind" | "recordKey" | "state">[]): Set<string> {
  const out = new Set<string>();
  for (const i of items) {
    if (i.kind === HK_KINDS.guestDone && (i.state === "pending" || i.state === "sending")) out.add(i.recordKey.replace("hk-request:", ""));
  }
  return out;
}

/* ---------- Photos ---------- */

export const HK_PHOTO_MAX_EDGE = 1280;
/** Stays under the server's limit (450 KB of picture, about 600 KB as text). */
export const HK_PHOTO_MAX_CHARS = 560_000;
export const HK_PHOTO_MAX_COUNT = 3;

/** Shrinks a picture to a small JPEG data URL, or null if it can't be made small enough. Browser only. */
export async function compressPhoto(file: File): Promise<string | null> {
  if (!file.type.startsWith("image/")) return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const scale = Math.min(1, HK_PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.72, 0.6, 0.48, 0.36]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= HK_PHOTO_MAX_CHARS) return url;
  }
  return null;
}
