"use client";

import { printReceiptHtml, receiptHtml } from "@/components/hms/cashier/cashier-ui";

export type OfflineReceiptStay = {
  reservationId: string;
  guestName: string;
  roomCode: string | null;
  confirmationCode: string;
};

export type OfflineTaken = { receiptNo: string | null; amount: number; method: string; reference: string; at: string };

/** Prints the receipt for money taken offline (OF-6), under the number this device gave it. */
export function printOfflineReceipt(stay: OfflineReceiptStay, currency: string, t: OfflineTaken) {
  if (!t.receiptNo) return false;
  return printReceiptHtml(
    receiptHtml(
      {
        id: t.receiptNo,
        receiptNo: t.receiptNo,
        receiptNumber: 0,
        reservationId: stay.reservationId,
        folioTransactionId: null,
        shiftId: null,
        folioNumber: null,
        guestName: stay.guestName,
        roomCode: stay.roomCode,
        summary: `Payment towards the bill, booking ${stay.confirmationCode}. Taken offline: it is added to the bill when the connection is back.`,
        amount: t.amount,
        tendered: null,
        changeGiven: 0,
        method: t.method,
        reference: t.reference || null,
        note: null,
        currency,
        hotelName: null,
        footer: null,
        cashierId: null,
        cashierName: null,
        issuedAt: t.at,
        voidedAt: null,
        voidedByName: null,
        voidReason: null,
        voidApprovedByName: null,
        printCount: 0,
      },
      false,
    ),
  );
}
