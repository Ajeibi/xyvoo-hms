import { newClientRef, type EnqueueInput, type OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";

/*
 * Inventory actions that can wait on a device (plan section 7). Pure builders, so the pages use the same
 * shapes the tests check. Queueable: count tallies (a count sheet) and waste / receiving notes saved as
 * DRAFTS. Never queued: posting stock movements to the ledger, transfers between stores, requisition issues.
 * No unit costs are ever saved on the device (plan 8.2): a receiving draft carries quantities only.
 */

export const INV_APP = "stores";
export const INV_SNAPSHOT = "inventory:data";
/** Saved copies live this long on the device (ms). */
export const INV_SNAPSHOT_TTL_MS = 12 * 3_600_000;
/** Matches INV_MAX_ACTION_AGE_HOURS on the server. */
export const INV_MAX_AGE_HOURS = 24;
/** The sheets started or opened for counting on this device. A sheet lives here until it has been sent. */
export const INV_SHEETS_INDEX = "inventory:sheets";
export const INV_SHEET_TTL_MS = 48 * 3_600_000;
export const invSheetKey = (ref: string) => `inventory:sheet:${ref}`;

export const INV_KINDS = {
  countSheet: "inv-count-sheet",
  wasteDraft: "inv-waste-draft",
  receivingDraft: "inv-receiving-draft",
} as const;

export type InvBuilt = Omit<EnqueueInput, "userId" | "slug" | "dept">;

const base = { maxAgeHours: INV_MAX_AGE_HOURS };
const SHEET_ENDPOINT = "/api/hotel/inventory/stock-counts/sheet";
const DRAFT_ENDPOINT = "/api/hotel/inventory/drafts";

export type InvSnapshotCount = {
  id: string;
  locationId: string;
  locationName: string;
  status: string;
  lines: { itemId: string; name: string; sku: string; unit: string; systemQty: number; countedQty: number | null }[];
};

/** What a store keeper needs to count and to log waste/receiving with no signal. Never any cost. */
export type InvSnapshotData = {
  slug: string;
  locations: { id: string; name: string }[];
  items: { id: string; sku: string; name: string; unit: string }[];
  /** Last known stock, per item and store. Shown as "as of" the time the copy was saved. */
  levels: { itemId: string; locationId: string; qty: number }[];
  counts: InvSnapshotCount[];
};

export type LocalSheetLine = {
  itemId: string;
  name: string;
  sku: string;
  unit: string;
  /** The stock level on screen when the sheet was opened. Sent with the tally. */
  seenQty: number;
  /** What the person typed ("" = not counted yet). */
  counted: string;
  /** When the figure was typed (device ms). */
  countedAt: number | null;
};

export type LocalSheet = {
  /** Stable reference of this sheet on this device. */
  ref: string;
  /** The count on the server, when the sheet was opened from one. Null for a count started on the device. */
  countId: string | null;
  locationId: string;
  locationName: string;
  startedAt: number;
  /** When the saved stock levels behind "seen" were fetched (ms). */
  seenAt: number;
  notes: string;
  lines: LocalSheetLine[];
  /** Set once the sheet was saved to send; it is kept until the server has taken it. */
  submittedAt: number | null;
};

const finiteNumber = (s: string) => {
  if (s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** A new sheet for a store, from the saved stock levels. Items the store holds, with the level seen. */
export function sheetFromSnapshot(snap: InvSnapshotData, locationId: string, fetchedAt: number, ref = newClientRef(), now = Date.now()): LocalSheet | null {
  const location = snap.locations.find((l) => l.id === locationId);
  if (!location) return null;
  const itemById = new Map(snap.items.map((i) => [i.id, i]));
  const lines: LocalSheetLine[] = [];
  for (const level of snap.levels) {
    if (level.locationId !== locationId) continue;
    const item = itemById.get(level.itemId);
    if (!item) continue;
    lines.push({ itemId: item.id, name: item.name, sku: item.sku, unit: item.unit, seenQty: level.qty, counted: "", countedAt: null });
  }
  lines.sort((a, b) => a.name.localeCompare(b.name));
  return { ref, countId: null, locationId, locationName: location.name, startedAt: now, seenAt: fetchedAt, notes: "", lines, submittedAt: null };
}

/** A sheet for a count that is already open on the server (so tallies go to that count). */
export function sheetFromCount(count: InvSnapshotCount, fetchedAt: number, ref = newClientRef(), now = Date.now()): LocalSheet {
  return {
    ref,
    countId: count.id,
    locationId: count.locationId,
    locationName: count.locationName,
    startedAt: now,
    seenAt: fetchedAt,
    notes: "",
    lines: count.lines.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      sku: l.sku,
      unit: l.unit,
      seenQty: l.systemQty,
      counted: l.countedQty == null ? "" : String(l.countedQty),
      countedAt: l.countedQty == null ? null : fetchedAt,
    })),
    submittedAt: null,
  };
}

export function setTally(sheet: LocalSheet, itemId: string, value: string, now = Date.now()): LocalSheet {
  return {
    ...sheet,
    lines: sheet.lines.map((l) => (l.itemId === itemId ? { ...l, counted: value, countedAt: finiteNumber(value) == null ? null : now } : l)),
  };
}

export function sheetProgress(sheet: LocalSheet) {
  const counted = sheet.lines.filter((l) => finiteNumber(l.counted) != null).length;
  return { counted, total: sheet.lines.length };
}

/** Counted minus seen, or null when not counted. Shown live next to the box. */
export function lineDifference(line: LocalSheetLine): number | null {
  const n = finiteNumber(line.counted);
  return n == null ? null : Math.round((n - line.seenQty) * 1000) / 1000;
}

export const sheetKey = (sheet: Pick<LocalSheet, "ref" | "countId">) => `inv-count:${sheet.countId ?? sheet.ref}`;

/**
 * Saves the sheet's tallies to send. Each tallied line carries the figure counted AND the stock level seen
 * (so the server can flag a difference instead of overwriting), with when it was counted.
 */
export function countSheetAction(sheet: LocalSheet, complete: boolean, clientRef = newClientRef()): InvBuilt {
  const lines = sheet.lines.flatMap((l) => {
    const n = finiteNumber(l.counted);
    return n == null ? [] : [{ itemId: l.itemId, countedQty: n, seenQty: l.seenQty, countedAt: new Date(l.countedAt ?? sheet.startedAt).toISOString() }];
  });
  return {
    ...base,
    clientRef,
    kind: INV_KINDS.countSheet,
    recordKey: sheetKey(sheet),
    endpoint: SHEET_ENDPOINT,
    payload: {
      ...(sheet.countId ? { countId: sheet.countId } : { sheetRef: sheet.ref }),
      locationId: sheet.locationId,
      notes: sheet.notes.trim() || undefined,
      complete,
      lines,
    },
    label: `${complete ? "Count finished" : "Count tallies"}, ${sheet.locationName}: ${lines.length} ${lines.length === 1 ? "line" : "lines"}`,
  };
}

export type WasteDraftInput = { locationId: string; locationName: string; itemId: string; itemName: string; qty: number; reason: string; note?: string };

export function wasteDraftAction(input: WasteDraftInput, clientRef = newClientRef()): InvBuilt {
  return {
    ...base,
    clientRef,
    kind: INV_KINDS.wasteDraft,
    recordKey: clientRef,
    endpoint: DRAFT_ENDPOINT,
    payload: {
      draft: { kind: "waste", locationId: input.locationId, itemId: input.itemId, itemName: input.itemName, qty: input.qty, reason: input.reason, note: input.note || undefined },
    },
    label: `Waste draft, ${input.locationName}: ${input.qty} × ${input.itemName}`,
  };
}

export type ReceivingDraftInput = {
  locationId: string;
  locationName: string;
  supplierId?: string;
  supplierName?: string;
  procurementReference?: string;
  notes?: string;
  lines: { itemId: string; itemName: string; qtyReceived: number }[];
};

export function receivingDraftAction(input: ReceivingDraftInput, clientRef = newClientRef()): InvBuilt {
  return {
    ...base,
    clientRef,
    kind: INV_KINDS.receivingDraft,
    recordKey: clientRef,
    endpoint: DRAFT_ENDPOINT,
    payload: {
      draft: {
        kind: "receiving",
        locationId: input.locationId,
        supplierId: input.supplierId || undefined,
        supplierName: input.supplierName || undefined,
        procurementReference: input.procurementReference || undefined,
        notes: input.notes || undefined,
        lines: input.lines.map((l) => ({ itemId: l.itemId, itemName: l.itemName, qtyReceived: l.qtyReceived })),
      },
    },
    label: `Receiving note, ${input.locationName}: ${input.lines.length} ${input.lines.length === 1 ? "line" : "lines"}`,
  };
}

type Queued = Pick<OutboxItem, "kind" | "state" | "payload" | "clientRef" | "createdAt" | "label" | "recordKey" | "message">;
const waiting = (i: Pick<OutboxItem, "state">) => i.state === "pending" || i.state === "sending";

/** The outbox item for a sheet, newest save first. */
export function sheetItems(sheet: Pick<LocalSheet, "ref" | "countId">, items: Queued[]) {
  return items.filter((i) => i.kind === INV_KINDS.countSheet && i.recordKey === sheetKey(sheet)).sort((a, b) => b.createdAt - a.createdAt);
}

/** "waiting" while a save is on the way, "review" when the server asked for a look, "sent" when nothing of it is left. */
export function sheetState(sheet: LocalSheet, items: Queued[]): "draft" | "waiting" | "review" | "sent" {
  if (!sheet.submittedAt) return "draft";
  const mine = sheetItems(sheet, items);
  if (mine.some(waiting)) return "waiting";
  if (mine.some((i) => i.state === "needs-review" || i.state === "failed")) return "review";
  return "sent";
}

/** Drafts waiting on this device, for the waste and receiving pages ("Not sent yet"). */
export function queuedDrafts(kind: "waste" | "receiving", items: Queued[]) {
  const want = kind === "waste" ? INV_KINDS.wasteDraft : INV_KINDS.receivingDraft;
  return items.filter((i) => i.kind === want && waiting(i));
}
