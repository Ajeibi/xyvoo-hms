/*
 * Receipt numbers for money taken with no connection (offline plan OF-6, decision 4). While online, each device
 * is given a short code (D07) and a block of numbers by the server. Offline it prints receipts from that block,
 * like RC-D07-0045, so two devices can never print the same number, and a number never changes once printed.
 * Plain logic: the device keeps the state in its own storage; the same format is read back by the server.
 */

/** Ask for a new block when fewer than this many numbers are left. */
export const SERIES_LOW_WATER = 10;
/** Numbers per block. */
export const SERIES_BLOCK_SIZE = 50;
export const RECEIPT_SERIES = "receipt";

export type SeriesBlock = { start: number; end: number };

export type SeriesState = {
  deviceId: string;
  deviceCode: string;
  prefix: string;
  /** Unused numbers, oldest block first. */
  blocks: SeriesBlock[];
  updatedAt: number;
};

export const DEVICE_RECEIPT_RE = /^([A-Za-z0-9]{1,12})-(D\d{2,4})-(\d{4,7})$/;

export function formatDeviceReceiptNo(prefix: string, deviceCode: string, n: number): string {
  return `${prefix || "RC"}-${deviceCode}-${String(n).padStart(4, "0")}`;
}

export function parseDeviceReceiptNo(no: string): { prefix: string; deviceCode: string; n: number } | null {
  const m = DEVICE_RECEIPT_RE.exec(no.trim());
  if (!m) return null;
  const n = Number(m[3]);
  return Number.isSafeInteger(n) && n > 0 ? { prefix: m[1], deviceCode: m[2], n } : null;
}

export function numbersLeft(s: SeriesState | null): number {
  if (!s) return 0;
  return s.blocks.reduce((t, b) => t + Math.max(0, b.end - b.start + 1), 0);
}

/** Takes `count` numbers from the front. Null when there aren't enough: nothing is taken then. */
export function takeNumbers(s: SeriesState, count: number, now = Date.now()): { numbers: string[]; state: SeriesState } | null {
  if (count < 1 || numbersLeft(s) < count) return null;
  const blocks = s.blocks.map((b) => ({ ...b }));
  const numbers: string[] = [];
  while (numbers.length < count) {
    const b = blocks[0];
    if (!b || b.start > b.end) {
      blocks.shift();
      continue;
    }
    numbers.push(formatDeviceReceiptNo(s.prefix, s.deviceCode, b.start));
    b.start += 1;
    if (b.start > b.end) blocks.shift();
  }
  return { numbers, state: { ...s, blocks, updatedAt: now } };
}

/**
 * Adds a block the server handed out. A new device code or prefix (the hotel changed it) starts afresh: numbers
 * from the old code are dropped, since the server only takes numbers that match the device's code.
 */
export function addBlock(s: SeriesState | null, got: { deviceId: string; deviceCode: string; prefix: string; start: number; end: number }, now = Date.now()): SeriesState {
  const same = s && s.deviceId === got.deviceId && s.deviceCode === got.deviceCode && s.prefix === got.prefix;
  const blocks = same ? s.blocks.filter((b) => b.start <= b.end) : [];
  if (!blocks.some((b) => b.start <= got.end && got.start <= b.end)) blocks.push({ start: got.start, end: got.end });
  blocks.sort((a, b) => a.start - b.start);
  return { deviceId: got.deviceId, deviceCode: got.deviceCode, prefix: got.prefix, blocks, updatedAt: now };
}

export function seriesKey(slug: string, deviceId: string) {
  return `hms-receipt-series:${slug.toLowerCase()}:${deviceId}`;
}

export function readSeries(raw: string | null): SeriesState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as SeriesState;
    if (!v || typeof v.deviceCode !== "string" || !Array.isArray(v.blocks)) return null;
    return v;
  } catch {
    return null;
  }
}
