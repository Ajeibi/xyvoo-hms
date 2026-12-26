"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { billBalance, billStatusLabel } from "@/lib/hms/bill-balance";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { PAYMENT_STATUS_LABEL } from "./payment-styles";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { useReceiptSeries } from "@/components/hms/pwa/offline/useReceiptSeries";
import { printOfflineReceipt } from "@/components/hms/frontdesk/offline-receipt";
import { FOLIO_MONEY_MAX_AGE_HOURS, FOLIO_PAYMENT_KIND, folioRecordKey } from "@/lib/hms/pwa/offline/folio-actions";

export function FrontDeskFolioSummary({
  slug,
  reservationId,
  folioNumber,
  currency,
  guestName,
  roomCode,
}: {
  slug: string;
  reservationId: string;
  folioNumber: string;
  currency: string;
  guestName?: string;
  roomCode?: string | null;
}) {
  const mutate = useHmsMutate(slug);
  const { state: offlineState } = useOffline();
  const online = offlineState.online;
  const series = useReceiptSeries(slug, offlineState.ready && online);
  const [balance, setBalance] = useState<number | null>(null);
  const [status, setStatus] = useState<string>("");
  const [payAmount, setPayAmount] = useState("");

  const reload = useCallback(async () => {
    const res = await fetch(
      `/api/hotel/folio?slug=${encodeURIComponent(slug)}&reservationId=${encodeURIComponent(reservationId)}`,
    );
    if (res.ok) {
      const data = await res.json();
      setBalance(data.folio.balance);
      setStatus(data.folio.displayStatus);
      if (data.folio.balance > 0) setPayAmount(String(data.folio.balance.toFixed(2)));
    }
  }, [slug, reservationId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Cash goes through the offline outbox like every folio payment (offline plan OF-6): offline it is kept on
  // this device with a receipt number from the device's own series and sent once the connection is back.
  const quickPay = async () => {
    const amount = Math.round(Number(payAmount) * 100) / 100;
    if (!amount || amount <= 0) return;
    const deviceReceiptNo = online ? null : series.take();
    const r = await mutate({
      endpoint: "/api/hotel/folio/payments",
      kind: FOLIO_PAYMENT_KIND,
      recordKey: folioRecordKey(reservationId),
      maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
      label: `Payment ${amount.toFixed(2)} (cash), folio ${folioNumber}${deviceReceiptNo ? `, receipt ${deviceReceiptNo}` : ""}`,
      payload: { reservationId, amount, method: "cash", ...(deviceReceiptNo ? { deviceReceiptNo } : {}) },
    });
    if (r.kind === "refused") {
      toastError("Could not post payment", r.message || "Try again.");
      return;
    }
    if (r.kind === "queued") {
      if (deviceReceiptNo) {
        printOfflineReceipt(
          { reservationId, guestName: guestName || "Guest", roomCode: roomCode ?? null, confirmationCode: "" },
          currency,
          { receiptNo: deviceReceiptNo, amount, method: "cash", reference: "", at: new Date().toISOString() },
        );
      }
      toastSuccess(deviceReceiptNo ? `Payment kept on this device, receipt ${deviceReceiptNo}` : "Payment kept on this device", "It is sent when the connection is back. Not synced yet.");
      setPayAmount("");
      return;
    }
    toastSuccess("Payment posted");
    setPayAmount("");
    void reload();
  };

  return (
    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 px-4 py-3">
      <p className="text-sm font-medium text-emerald-800">Folio</p>
      <p className="mt-1 text-sm font-medium text-slate-900">
        {folioNumber}
        {balance != null ? (
          <span className="ml-2 tabular-nums">
            · {billBalance(balance).inCredit ? billBalance(balance).label : "Balance"} {formatPricingAmount(billBalance(balance).amount, currency)}
          </span>
        ) : null}
      </p>
      {status ? (
        <p className="text-xs text-slate-600">
          {billStatusLabel(status as keyof typeof PAYMENT_STATUS_LABEL, billBalance(balance ?? 0), PAYMENT_STATUS_LABEL)}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Input
          value={payAmount}
          onChange={(e) => setPayAmount(e.target.value)}
          placeholder="Amount"
          type="number"
          className="h-8 max-w-30 text-sm"
        />
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => void quickPay()}>
          Post cash
        </Button>
        <Link
          href={`/hms/${slug}/frontdesk/folio?reservationId=${reservationId}`}
          className="text-xs font-medium text-blue-600 hover:underline"
        >
          Open full folio
        </Link>
      </div>
    </div>
  );
}
