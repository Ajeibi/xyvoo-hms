import {
  activePointerKey,
  dbNameFor,
  DEFAULT_SNAPSHOT_TTL_MS,
  NO_SNAPSHOT_APPS,
} from "@/lib/hms/pwa/offline/constants";
import { migrateOutboxItem, type OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";
import type { OutboxStorage } from "@/lib/hms/pwa/offline/sync-engine";

/*
 * The local store: one IndexedDB database per signed-in user and hotel, named xyvoo-{hotel}-{userId}.
 *   snapshots: read-only copies of screens' data, each with fetchedAt and a time to live
 *   outbox:    actions waiting to be sent
 *   meta:      last sync, app version, server time offset
 * Wiped on sign-out, on suspension, and snapshot by snapshot when its time to live is up.
 * Accounts, HR, Procurement and Cashier never get snapshots (plan 8.2).
 */

export type SnapshotSummary = {
  /** Shown by the data-free offline shell: a heading and a few plain lines. */
  title: string;
  lines: string[];
};

export type Snapshot = {
  key: string;
  app: string;
  fetchedAt: number;
  ttlMs: number;
  summary: SnapshotSummary;
  data: unknown;
};

const DB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots", { keyPath: "key" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "clientRef" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("The local store is busy. Close other tabs and try again."));
  });
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => resolve();
    r.onblocked = () => resolve();
  });
}

export type LocalStore = Awaited<ReturnType<typeof openLocalStore>>;

export async function openLocalStore(slug: string, userId: string, app: string) {
  const name = dbNameFor(slug, userId);
  const db = await openDb(name);
  // Another tab asked to delete this database (sign-out): let go so it can go.
  db.onversionchange = () => db.close();

  const getAll = async <T,>(store: string) => req<T[]>(db.transaction(store).objectStore(store).getAll());

  const outbox: OutboxStorage = {
    async list() {
      const rows = await getAll<unknown>("outbox");
      const items: OutboxItem[] = [];
      let seq = 0;
      for (const row of rows) {
        const item = migrateOutboxItem(row, { userId, slug, dept: app, seq: ++seq });
        if (item) items.push(item);
      }
      return items;
    },
    async put(item) {
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").put(item);
      await done(tx);
    },
    async delete(ref) {
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").delete(ref);
      await done(tx);
    },
    async clear() {
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").clear();
      await done(tx);
    },
  };

  const meta = {
    async get<T>(key: string): Promise<T | null> {
      const row = await req<{ key: string; value: T } | undefined>(db.transaction("meta").objectStore("meta").get(key));
      return row ? row.value : null;
    },
    async set(key: string, value: unknown) {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ key, value });
      await done(tx);
    },
  };

  const snapshots = {
    /** Refused (returns false) for departments that must not keep data on the device. */
    async put(key: string, data: unknown, summary: SnapshotSummary, ttlMs = DEFAULT_SNAPSHOT_TTL_MS) {
      if (NO_SNAPSHOT_APPS.includes(app)) return false;
      const tx = db.transaction("snapshots", "readwrite");
      const row: Snapshot = { key, app, fetchedAt: Date.now(), ttlMs, summary, data };
      tx.objectStore("snapshots").put(row);
      await done(tx);
      return true;
    },
    /** The snapshot, or null when missing or past its time to live (and then it is deleted). */
    async get(key: string): Promise<Snapshot | null> {
      const row = await req<Snapshot | undefined>(db.transaction("snapshots").objectStore("snapshots").get(key));
      if (!row) return null;
      if (Date.now() - row.fetchedAt > row.ttlMs) {
        const tx = db.transaction("snapshots", "readwrite");
        tx.objectStore("snapshots").delete(key);
        await done(tx);
        return null;
      }
      return row;
    },
    async list(): Promise<Snapshot[]> {
      return (await getAll<Snapshot>("snapshots")).filter((s) => Date.now() - s.fetchedAt <= s.ttlMs);
    },
    async purgeExpired() {
      const rows = await getAll<Snapshot>("snapshots");
      const stale = rows.filter((s) => Date.now() - s.fetchedAt > s.ttlMs);
      if (!stale.length) return 0;
      const tx = db.transaction("snapshots", "readwrite");
      for (const s of stale) tx.objectStore("snapshots").delete(s.key);
      await done(tx);
      return stale.length;
    },
    async clear() {
      const tx = db.transaction("snapshots", "readwrite");
      tx.objectStore("snapshots").clear();
      await done(tx);
    },
  };

  try {
    localStorage.setItem(activePointerKey(slug), JSON.stringify({ userId, app, db: name }));
  } catch {
    /* the shell then simply has nothing to show */
  }

  return {
    name,
    outbox,
    meta,
    snapshots,
    close: () => db.close(),
    /** Deletes the whole database, and the pointer the offline shell reads. */
    async wipe() {
      db.close();
      await deleteDb(name);
      try {
        const pointer = localStorage.getItem(activePointerKey(slug));
        if (pointer && (JSON.parse(pointer) as { db?: string }).db === name) localStorage.removeItem(activePointerKey(slug));
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * On a shared device another person may have used this hotel before: drop their saved screens (their
 * waiting actions stay, so they still go when they sign in again). With nothing waiting the whole store goes.
 */
export async function retireOtherUsersStore(slug: string, currentUserId: string) {
  try {
    const raw = localStorage.getItem(activePointerKey(slug));
    const pointer = raw ? (JSON.parse(raw) as { userId?: string; db?: string }) : null;
    if (!pointer?.db || !pointer.userId || pointer.userId === currentUserId) return;
    const db = await openDb(pointer.db);
    const waiting = await req<number>(db.transaction("outbox").objectStore("outbox").count());
    if (waiting === 0) {
      db.close();
      await deleteDb(pointer.db);
      return;
    }
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").clear();
    await done(tx);
    db.close();
  } catch {
    /* nothing to retire */
  }
}

