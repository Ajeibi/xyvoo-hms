"use client";

import { useCallback, useEffect, useState } from "react";
import { toastNoShift } from "@/components/hms/shifts/no-shift";
import { useRouter } from "next/navigation";
import type { FolioLineRow } from "@/lib/hms/folio";
import type { FbOrderWithItems } from "@/lib/hms/fb-types";
import { formatCurrencySymbol, formatPricingAmount } from "@/lib/hms/room-pricing";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { requestNotificationsRefresh } from "@/lib/hms/notifications-bus";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { RC_CHECK_OUT_MAX_AGE_HOURS, RC_STAY_KINDS } from "@/lib/hms/pwa/offline/reception-actions";
import { FOLIO_MONEY_MAX_AGE_HOURS, FOLIO_PAYMENT_KIND, folioRecordKey } from "@/lib/hms/pwa/offline/folio-actions";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { useReceiptSeries } from "@/components/hms/pwa/offline/useReceiptSeries";
import { printOfflineReceipt } from "@/components/hms/frontdesk/offline-receipt";
import { ExtraNightsNotice, type ExtraNightsInfo } from "@/components/hms/frontdesk/folio/ExtraNightsNotice";
import { PaymentConfirmationBanner } from "@/components/hms/frontdesk/PaymentConfirmationBanner";
import { PaymentConfirmationWait } from "@/components/hms/frontdesk/PaymentConfirmationWait";
import type { ConfirmationStatus, FallbackMode } from "@/lib/hms/payment-confirmation-shared";
import { CheckoutStayBill } from "@/components/hms/frontdesk/checkout/CheckoutStayBill";
import { CheckoutDiscountForm } from "@/components/hms/frontdesk/checkout/CheckoutDiscountForm";
import { PosTerminalSelect } from "@/components/hms/frontdesk/PosTerminalSelect";
import { InvoiceActions } from "@/components/hms/frontdesk/folio/InvoiceActions";
import { RefundForm } from "@/components/hms/frontdesk/folio/RefundForm";
import type { StaySummary } from "@/lib/hms/folio-stay-summary";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { CheckCircle2, CircleAlert, LogOut, Loader2, Search, Wallet } from "lucide-react";
import { HmsAlert, HmsIconBadge, hmsInput } from "@/components/hms/hms-ui";

type SearchHit = {
  reservationId: string;
  confirmationCode: string;
  folioNumber: string;
  status: string;
  roomCode: string | null;
  guestName: string;
};

type Step = "find" | "settle";

/** All F&B folio charges are posted with this exact description shape. */
function extractFbOrderNumber(line: FolioLineRow): string | null {
  if (line.reference) return line.reference;
  const match = line.description ? /F&B order (\S+)/.exec(line.description) : null;
  return match?.[1] ?? null;
}

/** Keeps the amount editable while showing it grouped with commas, e.g. 264,500.00 */
function formatAmountInputValue(raw: string) {
  if (!raw) return "";
  const [intPart, decPart] = raw.split(".");
  const digits = intPart.replace(/[^0-9]/g, "");
  if (!digits) return decPart !== undefined ? `.${decPart}` : "";
  const formattedInt = Number(digits).toLocaleString("en-NG");
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
}

function parseAmountInputValue(formatted: string) {
  return formatted.replace(/,/g, "").replace(/[^0-9.]/g, "");
}

export function FrontDeskCheckoutDialog({
  slug,
  currency,
  open,
  onOpenChange,
  initialRoomCode,
  initialReservationId,
}: {
  slug: string;
  currency: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialRoomCode?: string;
  initialReservationId?: string;
}) {
  const router = useRouter();
  const mutate = useHmsMutate(slug);
  const { state: offlineState } = useOffline();
  const series = useReceiptSeries(slug, offlineState.ready && offlineState.online);
  const [step, setStep] = useState<Step>("find");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [reservationId, setReservationId] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [guestName, setGuestName] = useState("");
  const [folioNumber, setFolioNumber] = useState("");
  const [roomTypeName, setRoomTypeName] = useState<string | null>(null);
  const [fbOrdersByNumber, setFbOrdersByNumber] = useState<Map<string, FbOrderWithItems>>(new Map());
  const [lines, setLines] = useState<FolioLineRow[]>([]);
  const [balance, setBalance] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [manualPayAmount, setManualPayAmount] = useState("");
  const [manualMethod, setManualMethod] = useState("cash");
  const [manualTerminalId, setManualTerminalId] = useState("");
  // CP-12: the payment waits for accounting before it goes on the bill and the guest leaves.
  const [waiting, setWaiting] = useState<ConfirmationStatus | null>(null);
  const [waitError, setWaitError] = useState<string | null>(null);
  const [overrideBalance, setOverrideBalance] = useState(false);
  const [cashFloatActive, setCashFloatActive] = useState<boolean | null>(null);
  const [confirmOverrideOpen, setConfirmOverrideOpen] = useState(false);
  /** What the server says is still owed, when an owner or admin may let the guest leave anyway. */
  const [owedToConfirm, setOwedToConfirm] = useState<number | null>(null);
  /** Someone who isn't an owner or admin needs a manager's PIN to let a guest leave owing. */
  const [pinNeeded, setPinNeeded] = useState(false);
  const [managerPin, setManagerPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [extraNights, setExtraNights] = useState<ExtraNightsInfo | null>(null);
  const [stay, setStay] = useState<StaySummary | null>(null);
  const [guestEmail, setGuestEmail] = useState<string | null>(null);
  // What the guest has really overpaid so far (not counting the early check-out credit, which is only posted at check-out).
  const [overpaid, setOverpaid] = useState(0);
  const [agent, setAgent] = useState<{ name: string; percent: number; commission: number; billed: boolean } | null>(null);
  const [toAccounts, setToAccounts] = useState<{ window: string; payerName: string; accountName: string | null; amount: number }[]>([]);

  const reset = useCallback(() => {
    setExtraNights(null);
    setStay(null);
    setToAccounts([]);
    setStep("find");
    setQuery("");
    setHits([]);
    setReservationId("");
    setRoomCode("");
    setGuestName("");
    setFolioNumber("");
    setRoomTypeName(null);
    setFbOrdersByNumber(new Map());
    setLines([]);
    setBalance(0);
    setError(null);
    setManualPayAmount("");
    setOverrideBalance(false);
    setCashFloatActive(null);
    setConfirmOverrideOpen(false);
    setOwedToConfirm(null);
    setPinNeeded(false);
    setManagerPin("");
    setPinError(null);
    setSubmitting(false);
  }, []);

  useEffect(() => {
    if (!open) {
      reset();
      return;
    }

    if (initialReservationId) {
      setReservationId(initialReservationId);
      setStep("settle");
    } else if (initialRoomCode) {
      setQuery(initialRoomCode);
      setRoomCode(initialRoomCode);
    }
  }, [open, slug, initialReservationId, initialRoomCode, reset]);

  const loadFolio = useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      try {
        const [res, fbRes] = await Promise.all([
          fetch(
            `/api/hotel/folio?slug=${encodeURIComponent(slug)}&reservationId=${encodeURIComponent(id)}`,
          ),
          fetch(
            `/api/hotel/fb/orders?slug=${encodeURIComponent(slug)}&reservationId=${encodeURIComponent(id)}&status=open,sent_to_kitchen,ready,closed,voided`,
          ),
        ]);
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "Could not load folio.");
          return;
        }
        if (data.reservation.status !== "checked_in") {
          setError("This stay is not checked in — nothing to check out.");
          setStep("find");
          return;
        }
        setReservationId(id);
        setGuestName(data.reservation.guestName ?? "");
        setFolioNumber(data.reservation.folioNumber);
        setRoomTypeName(data.reservation.roomTypeName ?? null);
        setLines(data.folio.lines);
        // What the guest pays: the balance once any early check-out credit is taken off. The
        // credit itself is only posted when the check-out completes.
        // Parts billed to a company account at check-out aren't the guest's to pay.
        const due = Number(data.billing?.dueNow ?? data.stay?.balanceAtCheckout ?? data.folio.balance) || 0;
        setToAccounts(data.billing?.toAccounts ?? []);
        setBalance(due);
        setExtraNights(data.extraNights ?? null);
        setStay(data.stay ?? null);
        setAgent(data.agent ?? null);
        setOverpaid(Math.max(0, -(data.billing?.windows?.find((w: { window: string; balance: number }) => w.window === "guest")?.balance ?? data.folio.balance)));
        setGuestEmail(data.reservation.guestEmail ?? null);
        setManualPayAmount(due > 0 ? String(due.toFixed(2)) : "");
        setStep("settle");

        const fbData = await fbRes.json().catch(() => ({}));
        if (fbRes.ok) {
          const map = new Map<string, FbOrderWithItems>();
          for (const order of (fbData.orders ?? []) as FbOrderWithItems[]) {
            map.set(order.order_number, order);
          }
          setFbOrdersByNumber(map);
        }

      } finally {
        setLoading(false);
      }
    },
    [slug],
  );

  useEffect(() => {
    if (open && initialReservationId && step === "settle" && !folioNumber) {
      void loadFolio(initialReservationId);
    }
  }, [open, initialReservationId, step, folioNumber, loadFolio]);

  useEffect(() => {
    if (!open || step !== "settle") return;
    fetch(`/api/hotel/cashier/shift?slug=${encodeURIComponent(slug)}&place=desk`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCashFloatActive(d ? Boolean(d.shift || d.deskDrawerHolder) : null))
      .catch(() => setCashFloatActive(null));
  }, [open, step, slug, balance]);

  const search = async (q?: string) => {
    const term = (q ?? query).trim();
    if (!term) return;
    setSearching(true);
    setError(null);
    setHits([]);
    try {
      const res = await fetch(
        `/api/hotel/folio/search?slug=${encodeURIComponent(slug)}&q=${encodeURIComponent(term)}&inHouse=1`,
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Search failed.");
        return;
      }
      const results = (data.results ?? []) as SearchHit[];
      setHits(results);
      if (results.length === 1) {
        const hit = results[0]!;
        setGuestName(hit.guestName);
        setRoomCode(hit.roomCode ?? term);
        await loadFolio(hit.reservationId);
      } else if (results.length === 0) {
        setError("No in-house guest found for that room, name, or reference.");
      }
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (open && initialRoomCode && !initialReservationId && !folioNumber) {
      void search(initialRoomCode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when dialog opens with room
  }, [open, initialRoomCode, initialReservationId]);

  type ConfirmFields = { paymentConfirmationId: string; confirmationFallback?: FallbackMode; fallbackPin?: string };
  const postManualPayment = async (confirm?: ConfirmFields) => {
    const amount = Math.round(Number(manualPayAmount) * 100) / 100;
    if (!amount || amount <= 0) return true;
    const online = offlineState.online;
    if (!online && manualMethod === "direct_bill") {
      toastError("Payment failed", "Direct bill needs a connection. Take cash or card now, or try again when you are back online.");
      return false;
    }
    // Offline (OF-6/OF-7) the payment waits on this device under the stay's key, so it is sent before the
    // check-out that follows it, with a receipt number from this device's own series.
    const deviceReceiptNo = online ? null : series.take();
    const confirmationCode = hits.find((h) => h.reservationId === reservationId)?.confirmationCode ?? "";
    const r = await mutate({
      endpoint: "/api/hotel/folio/payments",
      kind: FOLIO_PAYMENT_KIND,
      recordKey: folioRecordKey(reservationId),
      maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
      label: `Payment ${amount.toFixed(2)} (${manualMethod === "pos" ? "card machine" : manualMethod === "cash" ? "cash" : manualMethod === "transfer" ? "bank transfer" : "direct bill"}), booking ${confirmationCode}${deviceReceiptNo ? `, receipt ${deviceReceiptNo}` : ""}`,
      payload: {
        reservationId,
        amount,
        method: manualMethod,
        posTerminalId: manualMethod === "pos" ? manualTerminalId || null : null,
        place: "checkout",
        ...(deviceReceiptNo ? { deviceReceiptNo } : {}),
        ...(confirm ?? {}),
      },
    });
    if (r.kind === "refused") {
      const confirmation = (r.data as { confirmation?: ConfirmationStatus } | undefined)?.confirmation;
      if (r.code === "awaiting_confirmation" && confirmation) {
        setWaiting(confirmation);
        setWaitError(confirm && !/waiting for accounting/i.test(r.message ?? "") ? r.message || null : null);
        return false;
      }
      if (r.code === "no_open_shift") {
        setCashFloatActive(false);
        toastNoShift(slug, "Payment not recorded", r.message);
      } else toastError("Payment failed", r.message || "Try again.");
      return false;
    }
    setWaiting(null);
    setWaitError(null);
    if (r.kind === "queued") {
      if (deviceReceiptNo) {
        printOfflineReceipt(
          { reservationId, guestName: guestName || "Guest", roomCode: roomCode || null, confirmationCode },
          currency,
          { receiptNo: deviceReceiptNo, amount, method: manualMethod, reference: "", at: new Date().toISOString() },
        );
        toastSuccess(`Payment kept on this device, receipt ${deviceReceiptNo}`, "It is sent when the connection is back. Not synced yet.");
      } else {
        toastSuccess("Payment kept on this device", "It is sent when the connection is back. Not synced yet.");
      }
      return true;
    }
    toastSuccess("Payment recorded");
    await loadFolio(reservationId);
    return true;
  };

  /** `leaveOwing`: the amount an owner or admin has just agreed to leave unpaid. Any payment was recorded on the first try. */
  const completeCheckout = async (confirm?: ConfirmFields, leaveOwing?: number) => {
    setSubmitting(true);
    setError(null);
    try {
      if (leaveOwing == null && Number(manualPayAmount) > 0) {
        const paid = await postManualPayment(confirm);
        if (!paid) return;
      }
      const r = await mutate({
        endpoint: "/api/hotel/frontdesk/checkout",
        kind: RC_STAY_KINDS.checkOut,
        label: roomCode ? `Check out room ${roomCode}` : "Check out guest",
        recordKey: `rc-stay:${reservationId}`,
        maxAgeHours: RC_CHECK_OUT_MAX_AGE_HOURS,
        payload: {
          reservationId,
          roomCode: roomCode || undefined,
          overrideBalance: overrideBalance || leaveOwing != null,
          managerPin: managerPin.trim() || undefined,
          // What the bill showed on this device: offline, anything still owed stays on the bill after check-out.
          localBalance: Math.round((leaveOwing ?? remainingAfterPayment) * 100) / 100,
        },
      });
      if (r.kind === "refused" && r.code === "balance_due" && r.data?.canConfirm === true) {
        await loadFolio(reservationId);
        // Reloading fills in the full balance as a payment. Left empty here, so going back and pressing
        // Complete again can never record money nobody took.
        setManualPayAmount("");
        setOwedToConfirm(Number(r.data.balance) || 0);
        return;
      }
      if (r.kind === "refused" && r.code === "manager_pin") {
        await loadFolio(reservationId);
        setManualPayAmount("");
        setPinError(managerPin.trim() ? r.message : null);
        setManagerPin("");
        setPinNeeded(true);
        setOwedToConfirm(Number(r.data?.balance) || 0);
        return;
      }
      if (r.kind === "refused") {
        setError(r.message || "Checkout failed.");
        toastError("Checkout failed", r.message || "Checkout failed.");
        await loadFolio(reservationId);
        return;
      }
      if (r.kind === "queued") {
        toastSuccess(roomCode ? `Room ${roomCode} check-out kept on this device` : "Check-out kept on this device", "It is sent when the connection is back. Not synced yet.");
        onOpenChange(false);
        router.refresh();
        return;
      }
      if (r.outcome === "needs_attention" && r.message) toastError("Check-out needs a look", r.message);
      const data = r.data as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      toastSuccess(
        roomCode ? `Room ${roomCode} checked out` : "Guest checked out successfully",
        `${
          data.receiptSent
            ? `Room released, marked for housekeeping, and ${data.invoiceNumber ? `invoice ${data.invoiceNumber}` : "the invoice"} was emailed to ${data.receiptEmail}.`
            : `Room released and marked for housekeeping.${data.invoiceNumber ? ` Invoice ${data.invoiceNumber} is ready to print from the guest's bill.` : ""}`
        }${
          data.extraNights
            ? ` ${data.extraNights} extra night${data.extraNights === 1 ? " was" : "s were"} charged for staying past departure.`
            : ""
        }${
          data.commission
            ? ` Commission of ${formatPricingAmount(data.commission.amount, currency)} for ${data.commission.agent} was sent to Accounts${data.commission.status === "pending_approval" ? " for approval" : ""}.`
            : ""
        }${
          data.owedBack
            ? ` The guest is owed ${formatPricingAmount(data.owedBack, currency)} back: record it with Give money back on their bill.`
            : ""
        }${
          data.unchargedNights
            ? ` ${data.unchargedNights} later night${data.unchargedNights === 1 ? " was" : "s were"} not charged.`
            : ""
        }`,
      );
      onOpenChange(false);
      router.refresh();
      requestNotificationsRefresh();
    } finally {
      setSubmitting(false);
    }
  };

  const paymentNow = Number(manualPayAmount) || 0;
  const remainingAfterPayment = Math.max(0, balance - paymentNow);

  const handleCompleteClick = () => {
    if (overrideBalance && remainingAfterPayment > 0.01) {
      setConfirmOverrideOpen(true);
      return;
    }
    void completeCheckout();
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(90vh,calc(100vh-2rem))] max-w-lg flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 space-y-0 border-b border-slate-100 px-4 py-4 pr-12 text-left sm:px-6 sm:py-5">
          <HmsIconBadge icon={LogOut} meaning="rooms" />
          <div className="min-w-0">
            <DialogTitle className="font-heading">Check out guest</DialogTitle>
            <DialogDescription className="text-slate-600">
              {step === "find"
                ? "Enter a room number, guest name or booking reference to find the stay."
                : `Settle the bill and free up the room${roomCode ? ` (${roomCode})` : ""}.`}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
          {step === "find" ? (
            <div className="space-y-4">
              <label htmlFor="checkout-find" className="-mb-3 block text-sm font-medium text-slate-800">
                Find the guest
              </label>
              <div className="flex gap-2">
                <Input
                  id="checkout-find"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Room, guest name or booking reference"
                  className="h-11 rounded-xl border-slate-300"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void search();
                  }}
                />
                <Button
                  type="button"
                  className="h-11 shrink-0 rounded-xl px-4"
                  disabled={searching || !query.trim()}
                  onClick={() => void search()}
                >
                  {searching ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Search className="h-4 w-4" aria-hidden />
                  )}
                  {searching ? "Finding…" : "Find"}
                </Button>
              </div>
              {hits.length > 1 ? (
                <ul aria-label="Matching guests" className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-2">
                  {hits.map((h) => (
                    <li key={h.reservationId}>
                      <button
                        type="button"
                        className="w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                        onClick={() => {
                          setGuestName(h.guestName);
                          setRoomCode(h.roomCode ?? "");
                          void loadFolio(h.reservationId);
                        }}
                      >
                        <span className="font-medium text-slate-900">{h.guestName}</span>
                        <span className="mt-0.5 block text-slate-600">
                          {h.roomCode ? `Room ${h.roomCode}` : "No room"} · {h.confirmationCode}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : loading && !folioNumber ? (
            <CheckoutSettleSkeleton />
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm">
                <p className="font-semibold text-slate-900">{guestName || "Guest"}</p>
                <p className="text-slate-700">
                  Folio {folioNumber}
                  {roomCode ? ` · Room ${roomCode}` : ""}
                  {roomTypeName ? ` · ${roomTypeName}` : ""}
                </p>
                <p className="mt-2 text-sm text-slate-700">Balance to pay</p>
                <p className="font-heading text-2xl font-bold tabular-nums text-slate-900">
                  {formatPricingAmount(balance, currency)}
                </p>
              </div>

              {agent && !agent.billed ? (
                <p role="note" className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700">
                  {`Travel agent: ${agent.name} earns ${agent.percent}% of the room, about ${formatPricingAmount(agent.commission, currency)}. It's sent to Accounts as a bill to pay when you complete the check-out. The guest doesn't pay it.`}
                </p>
              ) : null}

              {toAccounts.length > 0 ? (
                <div role="note" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-950">
                  <p className="font-semibold">Billed to company accounts at check-out</p>
                  <ul className="mt-1 space-y-0.5">
                    {toAccounts.map((a) => (
                      <li key={a.window} className="flex justify-between gap-2">
                        <span>
                          {a.payerName}
                          {a.accountName && a.accountName !== a.payerName ? ` (${a.accountName} account)` : ""}
                        </span>
                        <span className="tabular-nums">{formatPricingAmount(a.amount, currency)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs">These go to Accounts as invoices. The guest only pays the balance above.</p>
                </div>
              ) : null}

              <PaymentConfirmationBanner slug={slug} reservationId={reservationId} refreshKey={balance} />

              <ExtraNightsNotice
                slug={slug}
                reservationId={reservationId}
                currency={currency}
                info={extraNights}
                onConfirmed={() => void loadFolio(reservationId)}
              />

              {stay ? <CheckoutStayBill stay={stay} currency={currency} toAccounts={toAccounts} /> : null}

              <RefundForm slug={slug} reservationId={reservationId} currency={currency} refundable={overpaid} onDone={() => void loadFolio(reservationId)} />

              <InvoiceActions slug={slug} reservationId={reservationId} isFinal={false} guestEmail={guestEmail} />

              <CheckoutDiscountForm
                slug={slug}
                reservationId={reservationId}
                currency={currency}
                onApplied={() => void loadFolio(reservationId)}
              />

              <details className="group rounded-xl border border-slate-200 text-sm">
                <summary className="cursor-pointer select-none rounded-xl px-3 py-2 font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  See every line on the bill
                </summary>
                <div className="space-y-3 border-t border-slate-100 p-3">
                {(() => {
                  const activeLines = lines.filter((l) => !l.voided_at);
                  const roomLines = activeLines.filter((l) => l.department === "rooms");
                  const fbLines = activeLines.filter((l) => l.department === "food_beverage");
                  const otherLines = activeLines.filter(
                    (l) => l.department !== "rooms" && l.department !== "food_beverage",
                  );

                  return (
                    <>
                      {roomLines.length > 0 ? (
                        <div className="overflow-hidden rounded-xl border border-slate-100 text-sm">
                          <p className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
                            Room{roomTypeName ? ` — ${roomTypeName}` : ""}
                          </p>
                          <table className="w-full">
                            <tbody>
                              {roomLines.map((l) => (
                                <tr key={l.id} className="border-t border-slate-50 first:border-0">
                                  <td className="px-3 py-2 text-slate-700">{l.description ?? l.kind}</td>
                                  <td className="px-3 py-2 text-right tabular-nums">
                                    {formatPricingAmount(l.amount, currency)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}

                      {fbLines.length > 0 ? (
                        <div className="overflow-hidden rounded-xl border border-slate-100 text-sm">
                          <p className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
                            Food and drink
                          </p>
                          <Accordion type="multiple" className="px-2">
                            {fbLines.map((l) => {
                              const orderNumber = extractFbOrderNumber(l);
                              const order = orderNumber ? fbOrdersByNumber.get(orderNumber) : undefined;
                              return (
                                <AccordionItem key={l.id} value={l.id} className="border-slate-100">
                                  <AccordionTrigger className="py-2 hover:no-underline">
                                    <span className="flex min-w-0 flex-1 items-center justify-between gap-2 pr-2">
                                      <span className="truncate text-slate-700">
                                        {l.description ?? l.kind}
                                      </span>
                                      <span className="shrink-0 tabular-nums text-slate-900">
                                        {formatPricingAmount(l.amount, currency)}
                                      </span>
                                    </span>
                                  </AccordionTrigger>
                                  <AccordionContent>
                                    {order && order.items.length > 0 ? (
                                      <ul className="space-y-1 text-xs text-slate-600">
                                        {order.items
                                          .filter((item) => item.kitchen_status !== "voided")
                                          .map((item) => (
                                            <li key={item.id} className="flex justify-between gap-2">
                                              <span className="min-w-0 truncate">
                                                {item.quantity}× {item.name_snapshot}
                                              </span>
                                              <span className="shrink-0 tabular-nums">
                                                {formatPricingAmount(
                                                  item.price_snapshot * item.quantity,
                                                  currency,
                                                )}
                                              </span>
                                            </li>
                                          ))}
                                      </ul>
                                    ) : (
                                      <p className="text-xs text-slate-600">The order details aren&apos;t available.</p>
                                    )}
                                  </AccordionContent>
                                </AccordionItem>
                              );
                            })}
                          </Accordion>
                        </div>
                      ) : null}

                      {otherLines.length > 0 ? (
                        <div className="overflow-hidden rounded-xl border border-slate-100 text-sm">
                          <p className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
                            Other
                          </p>
                          <table className="w-full">
                            <tbody>
                              {otherLines.map((l) => (
                                <tr key={l.id} className="border-t border-slate-50 first:border-0">
                                  <td className="px-3 py-2 text-slate-700">{l.description ?? l.kind}</td>
                                  <td className="px-3 py-2 text-right tabular-nums">
                                    {formatPricingAmount(l.amount, currency)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                    </>
                  );
                })()}
                </div>
              </details>

              {balance > 0.01 ? (
                <fieldset className="space-y-3 rounded-2xl border border-slate-200 p-4">
                  <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-slate-900">
                    <Wallet className="h-4 w-4 text-emerald-600" aria-hidden />
                    Take a payment
                  </legend>
                  <div>
                    <label htmlFor="checkout-pay-amount" className="mb-1 block text-sm font-medium text-slate-800">
                      Amount
                    </label>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-600" aria-hidden>
                        {formatCurrencySymbol(currency)}
                      </span>
                      <Input
                        id="checkout-pay-amount"
                        type="text"
                        inputMode="decimal"
                        className="h-11 rounded-xl border-slate-300 pl-8 tabular-nums"
                        value={formatAmountInputValue(manualPayAmount)}
                        onChange={(e) => setManualPayAmount(parseAmountInputValue(e.target.value))}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="checkout-pay-method" className="mb-1 block text-sm font-medium text-slate-800">
                      Paid by
                    </label>
                    <select
                      id="checkout-pay-method"
                      aria-describedby="checkout-pay-method-hint"
                      className={`${hmsInput} cursor-pointer`}
                      value={manualMethod}
                      onChange={(e) => setManualMethod(e.target.value)}
                    >
                      <option value="cash">Cash</option>
                      <option value="pos">Card machine (POS)</option>
                      <option value="transfer">Bank transfer</option>
                      <option value="direct_bill">Direct bill</option>
                    </select>
                    {manualMethod === "cash" ? (
                      <p id="checkout-pay-method-hint" className="mt-1 text-xs text-slate-600">
                        {cashFloatActive === false ? (
                          <>
                            Your shift isn&apos;t open, so cash can&apos;t be recorded yet.{" "}
                            <a href={`/hms/${slug}/frontdesk/shift`} target="_blank" rel="noreferrer" className="font-medium text-blue-700 underline">Open my shift</a> (opens in a new tab), then record the payment.
                          </>
                        ) : (
                          "The cash goes into your drawer for this shift."
                        )}
                      </p>
                    ) : manualMethod === "pos" ? (
                      <p id="checkout-pay-method-hint" className="mt-1 text-xs text-slate-600">
                        Card payments go straight on the folio, without the cash drawer.
                      </p>
                    ) : null}
                  </div>
                  <PosTerminalSelect slug={slug} method={manualMethod} value={manualTerminalId} onChange={setManualTerminalId} id="checkout-pay-terminal" />
                </fieldset>
              ) : (
                <p role="status" className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                  The bill is paid. You can check the guest out.
                </p>
              )}

              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                  checked={overrideBalance}
                  onChange={(e) => setOverrideBalance(e.target.checked)}
                />
                <span>
                  Manager override: let the guest leave with money still owed. Staff need a manager&apos;s PIN.
                </span>
              </label>
            </div>
          )}

          {waiting && step === "settle" ? (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
              <PaymentConfirmationWait
                slug={slug}
                place="checkout"
                initial={waiting}
                busy={submitting}
                serverError={waitError}
                onGoAhead={(fields) => void completeCheckout(fields)}
                onBack={() => {
                  setWaiting(null);
                  setWaitError(null);
                }}
              />
            </div>
          ) : null}

          {error ? (
            <div className="mt-4">
              <HmsAlert message={error} />
            </div>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 flex-row gap-2 border-t border-slate-100 px-4 py-4 sm:px-6 *:flex-1 sm:*:flex-none sm:justify-end">
          {step === "settle" ? (
            <>
              <Button type="button" variant="outline" className="rounded-xl" onClick={() => setStep("find")} disabled={loading || submitting}>
                Back
              </Button>
              <Button
                type="button"
                className="rounded-xl font-semibold"
                disabled={loading || submitting || !reservationId || !folioNumber || Boolean(waiting)}
                onClick={handleCompleteClick}
              >
                {submitting ? "Checking out…" : "Complete check-out"}
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" className="rounded-xl" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={confirmOverrideOpen} onOpenChange={setConfirmOverrideOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <span aria-hidden className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
            <CircleAlert className="h-5 w-5" />
          </span>
          <AlertDialogTitle className="font-heading">Check out with money still owed?</AlertDialogTitle>
          <AlertDialogDescription>
            {guestName || "This guest"}
            {roomCode ? ` (Room ${roomCode})` : ""} will be checked out under manager override.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-600">Balance to pay</span>
            <span className="font-medium tabular-nums text-slate-900">
              {formatPricingAmount(balance, currency)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-600">Paid now</span>
            <span className="font-medium tabular-nums text-slate-900">
              {formatPricingAmount(paymentNow, currency)}
            </span>
          </div>
          <div className="flex items-center justify-between border-t border-slate-200 pt-2">
            <span className="font-medium text-red-700">Waived (left unpaid)</span>
            <span className="font-semibold tabular-nums text-red-700">
              {formatPricingAmount(remainingAfterPayment, currency)}
            </span>
          </div>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => void completeCheckout()}>
            Check out anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog open={owedToConfirm != null} onOpenChange={(o) => (o ? undefined : setOwedToConfirm(null))}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <span aria-hidden className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
            <CircleAlert className="h-5 w-5" />
          </span>
          <AlertDialogTitle className="font-heading">This guest still owes {formatPricingAmount(owedToConfirm ?? 0, currency)}</AlertDialogTitle>
          <AlertDialogDescription>
            {`${guestName || "This guest"}${roomCode ? ` (Room ${roomCode})` : ""} hasn't paid the whole bill. If you check them out now, the amount stays unpaid on their bill.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {pinNeeded ? (
          <div>
            <label htmlFor="checkout-owing-pin" className="mb-1 block text-sm font-medium text-slate-800">
              Manager PIN
            </label>
            <Input
              id="checkout-owing-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className="h-11 max-w-48 rounded-xl border-slate-300"
              value={managerPin}
              aria-describedby="checkout-owing-pin-hint"
              aria-invalid={pinError ? true : undefined}
              onChange={(e) => setManagerPin(e.target.value)}
            />
            <p id="checkout-owing-pin-hint" role={pinError ? "alert" : undefined} className={`mt-1 text-xs ${pinError ? "text-red-700" : "text-slate-600"}`}>
              {pinError ?? "Only a manager can let a guest leave with money owed. Ask one to enter their PIN."}
            </p>
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Go back to the bill</AlertDialogCancel>
          <AlertDialogAction disabled={pinNeeded && !managerPin.trim()} onClick={() => void completeCheckout(undefined, owedToConfirm ?? 0)}>
            Check out anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

function CheckoutSettleSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <Skeleton className="h-4 w-32 bg-slate-200" />
        <Skeleton className="h-3.5 w-48 bg-slate-200" />
        <Skeleton className="mt-1 h-7 w-28 bg-slate-200" />
        <Skeleton className="h-3 w-20 bg-slate-200" />
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-100">
        <div className="border-b border-slate-100 bg-slate-50 px-3 py-2">
          <Skeleton className="h-3 w-16 bg-slate-200" />
        </div>
        <div className="space-y-2 p-3">
          <div className="flex items-center justify-between">
            <Skeleton className="h-3.5 w-32 bg-slate-200" />
            <Skeleton className="h-3.5 w-16 bg-slate-200" />
          </div>
          <div className="flex items-center justify-between">
            <Skeleton className="h-3.5 w-24 bg-slate-200" />
            <Skeleton className="h-3.5 w-16 bg-slate-200" />
          </div>
        </div>
      </div>
      <div className="space-y-2 rounded-xl border border-slate-200 p-4">
        <Skeleton className="h-3.5 w-36 bg-slate-200" />
        <Skeleton className="h-10 w-full rounded-md bg-slate-200" />
        <Skeleton className="h-10 w-full rounded-md bg-slate-200" />
      </div>
    </div>
  );
}
