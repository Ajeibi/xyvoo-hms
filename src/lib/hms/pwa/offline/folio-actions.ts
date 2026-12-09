import type { OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";
import { RC_PAYMENT_KIND, RC_PAYMENT_MAX_AGE_HOURS, rcStayKey } from "@/lib/hms/pwa/offline/reception-actions";

/*
 * Folio money offline (plan OF-6). Payments, charges, discounts and voids made on the folio screen go through
 * the shared write path under the stay's record key, so they are sent in the order they were made. Until they
 * reach the server they show on the bill as "Not synced yet" lines and the balance shown includes them.
 * Plain logic, tested in Node.
 */

export const FOLIO_PAYMENT_KIND = RC_PAYMENT_KIND;
export const FOLIO_CHARGE_KIND = "folio-charge";
export const FOLIO_DISCOUNT_KIND = "folio-discount";
export const FOLIO_VOID_KIND = "folio-void";
export const FOLIO_MONEY_MAX_AGE_HOURS = RC_PAYMENT_MAX_AGE_HOURS;

export const FOLIO_KINDS = [FOLIO_PAYMENT_KIND, FOLIO_CHARGE_KIND, FOLIO_DISCOUNT_KIND, FOLIO_VOID_KIND] as const;

export const folioRecordKey = rcStayKey;
/** The saved copy of one bill, kept each time it is opened online. */
export const folioSnapshotKey = (reservationId: string) => `folio:${reservationId}`;
export const FOLIO_ACTIVE_SNAPSHOT = "folio:active";
/** Bills are kept for three days, the same as money may wait in the outbox. */
export const FOLIO_SNAPSHOT_TTL_MS = FOLIO_MONEY_MAX_AGE_HOURS * 3600 * 1000;

export type PendingFolioLine = {
  clientRef: string;
  kind: string;
  label: string;
  /** What it does to the balance: charges add, payments and discounts take away. Voids are 0 here. */
  effect: number;
  state: OutboxItem["state"];
  message: string | null;
  receiptNo: string | null;
  /** The line a pending void is for. */
  voidLineId: string | null;
};

type ItemLike = Pick<OutboxItem, "kind" | "state" | "recordKey" | "payload" | "label" | "clientRef" | "seq"> & {
  message?: string | null;
};

/** Changes to this bill made on this device that have not reached the server yet, oldest first. */
export function pendingFolioLines(items: ItemLike[], reservationId: string): PendingFolioLine[] {
  const key = folioRecordKey(reservationId);
  return items
    .filter((i) => (FOLIO_KINDS as readonly string[]).includes(i.kind) && i.recordKey === key && i.state !== "synced")
    .sort((a, b) => a.seq - b.seq)
    .map((i) => {
      const p = (i.payload ?? {}) as Record<string, unknown>;
      const amount = Number(p.amount) || 0;
      const effect = i.kind === FOLIO_CHARGE_KIND ? amount : i.kind === FOLIO_VOID_KIND ? 0 : -amount;
      return {
        clientRef: i.clientRef,
        kind: i.kind,
        label: i.label,
        effect,
        state: i.state,
        message: i.message ?? null,
        receiptNo: typeof p.deviceReceiptNo === "string" ? p.deviceReceiptNo : null,
        voidLineId: typeof p.lineId === "string" ? p.lineId : null,
      };
    });
}

/** The balance shown while changes wait: the saved balance plus what the waiting changes do to it. */
export function balanceWithPending(balance: number, pending: Pick<PendingFolioLine, "effect" | "state">[]): number {
  const sum = pending.filter((p) => p.state !== "failed" && p.state !== "needs-review").reduce((t, p) => t + p.effect, 0);
  return Math.round((balance + sum) * 100) / 100;
}
