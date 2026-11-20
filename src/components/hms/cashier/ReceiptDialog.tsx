"use client";

import { useState } from "react";
import { Download, Printer, Ban } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { PinField, cashierApi, dateTime, downloadReceiptHtml, fmt, METHOD_LABEL, printReceiptHtml, receiptHtml } from "@/components/hms/cashier/cashier-ui";
import type { ReceiptRow } from "@/lib/hms/cashier/receipts";

/**
 * One receipt: what it says, Print (the first print is the original, later ones are logged COPIES),
 * Download, and Cancel (a void: needs a reason and a manager's PIN; the original stays on the register).
 */
export function ReceiptDialog({ slug, receipt, onClose, onChanged }: { slug: string; receipt: ReceiptRow | null; onClose: () => void; onChanged?: (r: ReceiptRow) => void }) {
  // Keyed by receipt, so opening another receipt starts with a clean form.
  return receipt ? <ReceiptDialogBody key={receipt.id} slug={slug} receipt={receipt} onClose={onClose} onChanged={onChanged} /> : null;
}

function ReceiptDialogBody({ slug, receipt, onClose, onChanged }: { slug: string; receipt: ReceiptRow; onClose: () => void; onChanged?: (r: ReceiptRow) => void }) {
  const [current, setCurrent] = useState<ReceiptRow>(receipt);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const [needsPin, setNeedsPin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const r = current;

  async function print() {
    setBusy(true);
    setError("");
    const res = await cashierApi<{ isCopy: boolean; receipt: ReceiptRow }>("/api/hotel/cashier/receipts", "POST", { slug, action: "print", id: r.id });
    setBusy(false);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't log the print.");
    setCurrent(res.data.receipt);
    onChanged?.(res.data.receipt);
    if (!printReceiptHtml(receiptHtml(res.data.receipt, res.data.isCopy))) setError("Your browser blocked the print window. Allow pop-ups for this site, then try again.");
  }

  async function download() {
    const isCopy = r.printCount > 0;
    downloadReceiptHtml(r, receiptHtml(r, isCopy));
  }

  async function confirmVoid() {
    setBusy(true);
    setError("");
    const res = await cashierApi<{ receipt: ReceiptRow }>("/api/hotel/cashier/receipts", "POST", { slug, action: "void", id: r.id, reason, approvalPin: pin || undefined });
    setBusy(false);
    if (res.requiresPin) setNeedsPin(true);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't cancel the receipt.");
    setCurrent(res.data.receipt);
    onChanged?.(res.data.receipt);
    setVoiding(false);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            Receipt {r.receiptNo}
            {r.voidedAt ? <HmsPill tone="red">Cancelled</HmsPill> : r.printCount > 0 ? <HmsPill tone="slate">Printed {r.printCount}×</HmsPill> : null}
          </DialogTitle>
          <DialogDescription>{dateTime(r.issuedAt)} · {r.cashierName}</DialogDescription>
        </DialogHeader>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {r.guestName ? (<><dt className="text-slate-600">Guest</dt><dd className="text-right font-medium text-slate-900">{r.guestName}</dd></>) : null}
          {r.roomCode ? (<><dt className="text-slate-600">Room</dt><dd className="text-right font-medium text-slate-900">{r.roomCode}</dd></>) : null}
          {r.folioNumber ? (<><dt className="text-slate-600">Folio</dt><dd className="text-right font-medium text-slate-900">{r.folioNumber}</dd></>) : null}
          <dt className="text-slate-600">Method</dt><dd className="text-right font-medium text-slate-900">{METHOD_LABEL[r.method] ?? r.method}</dd>
          {r.reference ? (<><dt className="text-slate-600">Reference</dt><dd className="text-right font-medium text-slate-900">{r.reference}</dd></>) : null}
          <dt className="text-slate-600">Amount</dt><dd className="text-right text-base font-bold text-slate-900">{fmt(r.amount, r.currency)}</dd>
          {r.tendered != null && r.changeGiven > 0 ? (<><dt className="text-slate-600">Cash received</dt><dd className="text-right">{fmt(r.tendered, r.currency)}</dd><dt className="text-slate-600">Change given</dt><dd className="text-right">{fmt(r.changeGiven, r.currency)}</dd></>) : null}
        </dl>
        {r.summary ? <p className="text-xs text-slate-600">{r.summary}</p> : null}
        {r.voidedAt ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            Cancelled {dateTime(r.voidedAt)} by {r.voidedByName}. Approved by {r.voidApprovedByName}. Reason: {r.voidReason}
          </p>
        ) : null}

        <HmsAlert message={error} />

        {voiding ? (
          <div className="space-y-3 rounded-xl border border-slate-200 p-3">
            <p className="text-sm text-slate-700">Cancelling puts this payment back on the bill and out of your drawer count. The receipt stays on the register as cancelled.</p>
            <div>
              <label htmlFor="void-reason" className="mb-1 block text-sm font-medium text-slate-800">Why is it cancelled?</label>
              <input id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={hmsInput} maxLength={300} />
            </div>
            {needsPin ? <PinField id="void-pin" value={pin} onChange={setPin} /> : null}
            <div className="flex gap-2">
              <button type="button" className={hmsButton.primary} disabled={busy || !reason.trim()} onClick={confirmVoid}>Cancel receipt</button>
              <button type="button" className={hmsButton.secondary} onClick={() => setVoiding(false)}>Keep it</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={hmsButton.primary} disabled={busy} onClick={print}>
              <Printer className="h-4 w-4" aria-hidden /> {r.printCount > 0 ? "Print COPY" : "Print"}
            </button>
            <button type="button" className={hmsButton.secondary} onClick={download}>
              <Download className="h-4 w-4" aria-hidden /> Download
            </button>
            {!r.voidedAt ? (
              <button type="button" className={hmsButton.danger} onClick={() => setVoiding(true)}>
                <Ban className="h-4 w-4" aria-hidden /> Cancel receipt
              </button>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
