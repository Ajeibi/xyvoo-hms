"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import PhoneInput from "react-phone-number-input";
import type { FolioLineRow } from "@/lib/hms/folio";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { PosTerminalSelect } from "@/components/hms/frontdesk/PosTerminalSelect";
import { PaymentConfirmationBanner } from "@/components/hms/frontdesk/PaymentConfirmationBanner";
import { PaymentConfirmationWait } from "@/components/hms/frontdesk/PaymentConfirmationWait";
import type { ConfirmationStatus, FallbackMode } from "@/lib/hms/payment-confirmation-shared";
import { PAYMENT_STATUS_LABEL } from "@/components/hms/frontdesk/board/payment-styles";
import { ArrowLeft, Banknote, Building2, Coins, Percent, Plus, Receipt, Search, Wallet } from "lucide-react";
import {
  HmsCard,
  HmsEmptyState,
  HmsField,
  HmsPage,
  HmsPageHeader,
  HmsPill,
  HmsStatStrip,
  HmsStatTile,
  hmsButton,
  hmsInput,
} from "@/components/hms/hms-ui";
import { HmsFilterChips, HmsSectionIntro } from "@/components/hms/hms-ui-client";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toastError, toastInfo, toastSuccess } from "@/lib/app-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { ExtraNightsNotice, type ExtraNightsInfo } from "@/components/hms/frontdesk/folio/ExtraNightsNotice";
import { InvoiceActions } from "@/components/hms/frontdesk/folio/InvoiceActions";
import { FolioWindowsPanel } from "@/components/hms/frontdesk/folio/FolioWindowsPanel";
import { FolioLoyaltyCard } from "@/components/hms/frontdesk/folio/FolioLoyaltyCard";
import { RefundForm } from "@/components/hms/frontdesk/folio/RefundForm";
import { TravelAgentCard, type StayAgent } from "@/components/hms/frontdesk/folio/TravelAgentCard";
import { CreditLimitBanner, CreditLimitCard, type StayCredit } from "@/components/hms/frontdesk/folio/CreditLimitCard";
import { CashOnlySwitch } from "@/components/hms/frontdesk/folio/CashOnlySwitch";
import { WINDOW_LABEL, type WindowSummary } from "@/lib/hms/folio-windows-shared";
import type { FolioSplitLeg } from "@/lib/hms/folio";
import type { CardTakings } from "@/lib/hms/folio-refunds";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { useReceiptSeries } from "@/components/hms/pwa/offline/useReceiptSeries";
import { NotSentYet, SavedCopyBanner } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { printOfflineReceipt } from "@/components/hms/frontdesk/offline-receipt";
import { describeMutate, type MutateResult, type MutateSpec } from "@/lib/hms/pwa/offline/mutate";
import {
  FOLIO_ACTIVE_SNAPSHOT,
  FOLIO_CHARGE_KIND,
  FOLIO_DISCOUNT_KIND,
  FOLIO_MONEY_MAX_AGE_HOURS,
  FOLIO_PAYMENT_KIND,
  FOLIO_SNAPSHOT_TTL_MS,
  FOLIO_VOID_KIND,
  balanceWithPending,
  folioRecordKey,
  folioSnapshotKey,
  pendingFolioLines,
} from "@/lib/hms/pwa/offline/folio-actions";

type FolioPayload = {
  reservation: {
    id: string;
    confirmationCode: string;
    folioNumber: string;
    status: string;
    settlementMethod: string;
    billToAccount: string | null;
    poNumber: string | null;
    billToContactName?: string | null;
    billToContactPhone?: string | null;
    billToContactEmail?: string | null;
    folioSplitNotes: string | null;
    commissionPlan: string | null;
    commissionValue: number | null;
    guestEmail?: string | null;
    guestPhone?: string | null;
  };
  folio: {
    lines: FolioLineRow[];
    charges: number;
    credits: number;
    balance: number;
    displayStatus: string;
    guestLegBalance: number;
    companyLegBalance: number;
  };
  settings: { allowCheckoutWithBalance: boolean; hasManagerPin: boolean };
  extraNights?: ExtraNightsInfo;
  billing?: { windows: WindowSummary[]; dueNow: number };
  agent?: StayAgent;
  credit?: StayCredit;
};

type SearchHit = {
  reservationId: string;
  confirmationCode: string;
  folioNumber: string;
  guestName: string;
  roomCode: string | null;
  status: string;
  balance?: number;
  lastActivityAt?: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  checked_in: "Staying now",
  checked_out: "Checked out",
};

export function FrontDeskFolioClient({ slug, currency }: { slug: string; currency: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialId = searchParams.get("reservationId");
  const initialCode = searchParams.get("code");

  const [query, setQuery] = useState("");
  const [payMethod, setPayMethod] = useState("cash");
  // CP-12: a payment the hotel wants accounting to confirm before it goes on the bill. The form stays filled in
  // underneath, so "back" returns to it.
  const [payWait, setPayWait] = useState<{ status: ConfirmationStatus; spec: MutateSpec; done: string; form: HTMLFormElement; error: string | null } | null>(null);
  const [payWaitBusy, setPayWaitBusy] = useState(false);
  const [payTerminal, setPayTerminal] = useState("");
  const [fxMethod, setFxMethod] = useState("cash");
  const [fxTerminal, setFxTerminal] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [reservationId, setReservationId] = useState(initialId ?? "");
  const [payload, setPayload] = useState<FolioPayload | null>(null);
  const [legFilter, setLegFilter] = useState<"all" | FolioSplitLeg>("all");
  const [tab, setTab] = useState<"folio" | "cash-float">("folio");
  const [cashSession, setCashSession] = useState<Record<string, unknown> | null>(null);
  const [cardTakings, setCardTakings] = useState<CardTakings | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeList, setActiveList] = useState<SearchHit[]>([]);
  const [activeListLoading, setActiveListLoading] = useState(true);
  // Offline (OF-6): the bill and the list are kept on the device each time they load online, and money taken
  // with no connection waits in the outbox, shown on the bill as "Not synced yet".
  const { manager, state: offlineState } = useOffline();
  const mutate = useHmsMutate(slug);
  const series = useReceiptSeries(slug, offlineState.ready && offlineState.online);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const pending = useMemo(
    () => (reservationId ? pendingFolioLines(offlineState.items, reservationId) : []),
    [offlineState.items, reservationId],
  );
  const pendingVoids = useMemo(() => new Set(pending.map((p) => p.voidLineId).filter((x): x is string => !!x)), [pending]);
  const loadFolio = useCallback(
    async (id: string) => {
      if (!id) return;
      setLoading(true);
      try {
        const res = await fetch(
          `/api/hotel/folio?slug=${encodeURIComponent(slug)}&reservationId=${encodeURIComponent(id)}`,
        ).catch(() => null);
        if (res?.ok) {
          const data = (await res.json()) as FolioPayload;
          setPayload(data);
          setReservationId(id);
          setSavedAt(null);
          void manager
            ?.saveSnapshot(
              folioSnapshotKey(id),
              data,
              {
                title: `Bill ${data.reservation.folioNumber}`,
                lines: [`Booking ${data.reservation.confirmationCode}`, `Still to pay: ${data.folio.balance.toFixed(2)}`],
              },
              FOLIO_SNAPSHOT_TTL_MS,
            )
            .catch(() => undefined);
        } else if (!res || res.status >= 500 || res.status === 401 || res.status === 408) {
          // No connection: show the copy saved the last time this bill was opened, if there is one.
          const snap = await manager?.getSnapshot(folioSnapshotKey(id)).catch(() => null);
          if (snap?.data) {
            setPayload(snap.data as FolioPayload);
            setReservationId(id);
            setSavedAt(snap.fetchedAt);
          }
        }
      } finally {
        setLoading(false);
      }
    },
    [slug, manager],
  );

  const loadCashFloat = useCallback(async () => {
    const res = await fetch(`/api/hotel/folio/cash-float?slug=${encodeURIComponent(slug)}`);
    if (res.ok) {
      const data = (await res.json()) as { session: Record<string, unknown> | null; card?: CardTakings | null };
      setCashSession(data.session);
      setCardTakings(data.card ?? null);
    }
  }, [slug]);

  const loadActiveList = useCallback(async () => {
    setActiveListLoading(true);
    try {
      const res = await fetch(`/api/hotel/folio/active?slug=${encodeURIComponent(slug)}`).catch(() => null);
      if (res?.ok) {
        const data = (await res.json()) as { results: SearchHit[] };
        setActiveList(data.results);
        void manager
          ?.saveSnapshot(FOLIO_ACTIVE_SNAPSHOT, data.results, { title: "Guest bills", lines: [`${data.results.length} bills open`] }, FOLIO_SNAPSHOT_TTL_MS)
          .catch(() => undefined);
      } else {
        const snap = await manager?.getSnapshot(FOLIO_ACTIVE_SNAPSHOT).catch(() => null);
        if (Array.isArray(snap?.data)) setActiveList(snap.data as SearchHit[]);
      }
    } finally {
      setActiveListLoading(false);
    }
  }, [slug, manager]);

  /** The guest and room for the open bill, from the lists on screen (the bill itself does not carry them). */
  const stayInfo = () => {
    const hit = [...hits, ...activeList].find((h) => h.reservationId === reservationId);
    return {
      reservationId,
      guestName: hit?.guestName ?? "Guest",
      roomCode: hit?.roomCode ?? null,
      confirmationCode: payload?.reservation.confirmationCode ?? "",
    };
  };

  /**
   * Sends one money change through the shared write path. Saved: the bill reloads. Kept on the device: it shows
   * at once as a "Not synced yet" line. Refused: the reason is shown and the form keeps what was typed.
   */
  // A change made on this device has left the "not synced yet" list (sent, or dropped): load the bill again so
  // the balance comes from the server rather than the copy taken before it synced.
  const pendingRefs = pending.map((p) => p.clientRef).join(",");
  const lastPendingRefs = useRef(pendingRefs);
  useEffect(() => {
    const before = lastPendingRefs.current ? lastPendingRefs.current.split(",") : [];
    lastPendingRefs.current = pendingRefs;
    const now = new Set(pendingRefs ? pendingRefs.split(",") : []);
    if (reservationId && before.some((ref) => !now.has(ref))) {
      void loadFolio(reservationId);
      void loadActiveList();
    }
  }, [pendingRefs, reservationId, loadFolio, loadActiveList]);

  const runMoney = async (form: HTMLFormElement, spec: MutateSpec, done: string, failTitle: string): Promise<MutateResult | null> => {
    const r = await mutate(spec);
    const confirmation = r.kind === "refused" ? (r.data as { confirmation?: ConfirmationStatus } | undefined)?.confirmation : undefined;
    if (r.kind === "refused" && r.code === "awaiting_confirmation" && confirmation) {
      const resent = Boolean(spec.payload.paymentConfirmationId);
      setPayWait({ status: confirmation, spec, done, form, error: resent && !/waiting for accounting/i.test(r.message ?? "") ? r.message || null : null });
      return null;
    }
    if (spec.endpoint === "/api/hotel/folio/payments") setPayWait(null);
    const d = describeMutate(r, done);
    if (!d.ok) {
      toastError(failTitle, d.error);
      return null;
    }
    if (d.error) toastInfo(done, d.error);
    else if (r.kind === "queued") toastInfo("Not synced yet", d.notice);
    else toastSuccess(d.notice);
    form.reset();
    if (r.kind === "saved") {
      void loadFolio(reservationId);
      void loadActiveList();
      router.refresh();
    }
    return r;
  };

  useEffect(() => {
    if (initialId) {
      void loadFolio(initialId);
    } else if (initialCode) {
      void (async () => {
        const res = await fetch(
          `/api/hotel/folio/search?slug=${encodeURIComponent(slug)}&q=${encodeURIComponent(initialCode)}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { results: SearchHit[] };
        const match =
          data.results.find((r) => r.confirmationCode === initialCode) ?? data.results[0];
        if (match) void loadFolio(match.reservationId);
      })();
    }
    void loadCashFloat();
    void loadActiveList();
  }, [initialId, initialCode, loadFolio, loadCashFloat, loadActiveList, slug]);

  const search = async () => {
    if (!query.trim()) return;
    const res = await fetch(
      `/api/hotel/folio/search?slug=${encodeURIComponent(slug)}&q=${encodeURIComponent(query.trim())}`,
    );
    if (res.ok) {
      const data = (await res.json()) as { results: SearchHit[] };
      setHits(data.results);
    }
  };

  const postCharge = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reservationId) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const amount = Math.round(Number(fd.get("amount")) * 100) / 100;
    const description = String(fd.get("description") ?? "").trim();
    await runMoney(
      form,
      {
        endpoint: "/api/hotel/folio/charges",
        kind: FOLIO_CHARGE_KIND,
        recordKey: folioRecordKey(reservationId),
        maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
        label: `Charge ${amount.toFixed(2)}: ${description}, booking ${payload?.reservation.confirmationCode ?? ""}`,
        payload: {
          reservationId,
          amount,
          description,
          department: fd.get("department") || undefined,
          splitLeg: fd.get("splitLeg") || undefined,
        },
      },
      "Charge posted.",
      "Could not post charge",
    );
  };

  const postPayment = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reservationId) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const amount = Math.round(Number(fd.get("amount")) * 100) / 100;
    const method = String(fd.get("method") ?? "cash");
    const reference = String(fd.get("reference") ?? "").trim();
    const online = offlineState.online;
    if (!online && method === "direct_bill") {
      toastError("Could not post payment", "Direct bill needs a connection. Take cash or card now, or try again when you are back online.");
      return;
    }
    // Offline, the receipt number comes from this device's own series (RC-D07-0045), so two devices never
    // print the same number. Online, the server numbers the receipt as usual.
    const deviceReceiptNo = online ? null : series.take();
    const r = await runMoney(
      form,
      {
        endpoint: "/api/hotel/folio/payments",
        kind: FOLIO_PAYMENT_KIND,
        recordKey: folioRecordKey(reservationId),
        maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
        label: `Payment ${amount.toFixed(2)} (${method === "pos" ? "card machine" : method === "cash" ? "cash" : method === "transfer" ? "bank transfer" : "direct bill"}), booking ${payload?.reservation.confirmationCode ?? ""}${deviceReceiptNo ? `, receipt ${deviceReceiptNo}` : ""}`,
        payload: {
          reservationId,
          amount,
          method,
          place: "guest_bill",
          posTerminalId: method === "pos" ? fd.get("posTerminalId") || null : null,
          reference: reference || undefined,
          splitLeg: fd.get("splitLeg") || undefined,
          ...(deviceReceiptNo ? { deviceReceiptNo } : {}),
        },
      },
      deviceReceiptNo ? `Payment recorded, receipt ${deviceReceiptNo}.` : "Payment posted.",
      "Could not post payment",
    );
    if (r?.kind === "queued" && deviceReceiptNo) {
      printOfflineReceipt(stayInfo(), currency, { receiptNo: deviceReceiptNo, amount, method, reference, at: new Date().toISOString() });
    } else if (r?.kind === "queued" && !online) {
      toastInfo("No receipt number on this device", "Print a receipt from the cashier screen once the payment has synced.");
    }
  };

  const resendWaitingPayment = async (fields: { paymentConfirmationId: string; confirmationFallback?: FallbackMode; fallbackPin?: string }) => {
    if (!payWait) return;
    setPayWaitBusy(true);
    try {
      await runMoney(payWait.form, { ...payWait.spec, payload: { ...payWait.spec.payload, ...fields } }, payWait.done, "Could not post payment");
    } finally {
      setPayWaitBusy(false);
    }
  };

  const applyDiscount = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reservationId) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const amount = Math.round(Number(fd.get("amount")) * 100) / 100;
    const description = String(fd.get("description") ?? "").trim();
    const managerPin = String(fd.get("managerPin") ?? "").trim();
    await runMoney(
      form,
      {
        endpoint: "/api/hotel/folio/discounts",
        kind: FOLIO_DISCOUNT_KIND,
        recordKey: folioRecordKey(reservationId),
        maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
        // Offline, the manager PIN is checked on this device and only a proof is kept (OF-8).
        offline: "queue",
        label: `Discount ${amount.toFixed(2)}: ${description}, booking ${payload?.reservation.confirmationCode ?? ""}`,
        payload: {
          reservationId,
          amount,
          description,
          splitLeg: fd.get("splitLeg") || undefined,
          ...(managerPin ? { managerPin } : {}),
        },
      },
      "Discount applied.",
      "Could not apply discount",
    );
  };
  const postFxPayment = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reservationId) return;
    const fd = new FormData(e.currentTarget);
    const originalAmount = Number(fd.get("originalAmount"));
    const fxRate = Number(fd.get("fxRate"));
    const res = await fetch("/api/hotel/folio/fx-payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        reservationId,
        originalAmount,
        originalCurrency: (fd.get("originalCurrency") as string)?.toUpperCase(),
        fxRate,
        amountLocal: Math.round(originalAmount * fxRate * 100) / 100,
        method: fd.get("method"),
        posTerminalId: fd.get("method") === "pos" ? fd.get("posTerminalId") || null : null,
        reference: fd.get("reference") || undefined,
        splitLeg: fd.get("splitLeg") || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not post FX payment", data.error ?? "Try again.");
      return;
    }
    toastSuccess("FX payment posted");
    e.currentTarget.reset();
    void loadFolio(reservationId);
    void loadActiveList();
    router.refresh();
  };

  const transferCharge = async (lineId: string) => {
    const targetCode = prompt("Confirmation code of the folio to transfer this charge to:");
    if (!targetCode?.trim()) return;
    const searchRes = await fetch(
      `/api/hotel/folio/search?slug=${encodeURIComponent(slug)}&q=${encodeURIComponent(targetCode.trim())}`,
    );
    const searchData = (await searchRes.json().catch(() => ({}))) as { results?: SearchHit[] };
    const target = searchData.results?.find(
      (r) => r.confirmationCode.toLowerCase() === targetCode.trim().toLowerCase(),
    );
    if (!target) {
      toastError("Could not find that folio", "Check the confirmation code and try again.");
      return;
    }
    if (target.reservationId === reservationId) {
      toastError("Could not transfer charge", "Pick a different folio to transfer to.");
      return;
    }
    const res = await fetch("/api/hotel/folio/transfer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, lineId, targetReservationId: target.reservationId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not transfer charge", data.error ?? "Try again.");
      return;
    }
    toastSuccess(`Charge transferred to ${target.confirmationCode}`);
    void loadFolio(reservationId);
    void loadActiveList();
    router.refresh();
  };

  const reassignSplitLeg = async (lineIds: string[], splitLeg: FolioSplitLeg) => {
    if (!reservationId || lineIds.length === 0) return;
    const res = await fetch("/api/hotel/folio/lines/split-leg", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, reservationId, lineIds, splitLeg }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not move charges", data.error ?? "Try again.");
      return;
    }
    toastSuccess(`Moved ${data.count} line${data.count === 1 ? "" : "s"} to the ${splitLeg} leg`);
    void loadFolio(reservationId);
    router.refresh();
  };

  const voidLine = async (line: FolioLineRow, reason: string, managerPin: string): Promise<boolean> => {
    const r = await mutate({
      endpoint: "/api/hotel/folio/lines/void",
      kind: FOLIO_VOID_KIND,
      recordKey: folioRecordKey(reservationId),
      maxAgeHours: FOLIO_MONEY_MAX_AGE_HOURS,
      // Offline, the manager PIN is checked on this device and only a proof is kept (OF-8).
      offline: "queue",
      label: `Void ${line.description ?? "charge"} (${Number(line.amount).toFixed(2)}), booking ${payload?.reservation.confirmationCode ?? ""}`,
      payload: { lineId: line.id, reservationId, reason, ...(managerPin ? { managerPin } : {}) },
    });
    const d = describeMutate(r, "Charge voided.");
    if (!d.ok) {
      toastError("Could not void line", d.error);
      return false;
    }
    if (d.error) toastInfo("Charge voided.", d.error);
    else if (r.kind === "queued") toastInfo("Not synced yet", d.notice);
    else toastSuccess(d.notice);
    return true;
  };

  const shownBalance = balanceWithPending(payload?.folio.balance ?? 0, pending);

  const lines =
    payload?.folio.lines.filter((l) => {
      if (legFilter === "all") return true;
      return l.split_leg === legFilter;
    }) ?? [];

  return (
    <HmsPage wide>
      <Link
        href={`/hms/${slug}/frontdesk`}
        className="inline-flex items-center gap-2 rounded-lg text-sm font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Back to the front desk
      </Link>
      <HmsPageHeader
        eyebrow="Front desk"
        meaning="money"
        title="Guest bills"
        description="Find a guest's bill (folio), add charges and take payments. The cash float tracks the money in the till."
      />

      <HmsFilterChips
        label="Show"
        meaning="money"
        options={[
          { value: "folio", label: "Guest bills" },
          { value: "cash-float", label: "Cash float" },
        ]}
        value={tab}
        onChange={(next) => {
          setTab(next);
          // Payments may have been taken since the page opened: show the till as it is now.
          if (next === "cash-float") void loadCashFloat();
        }}
      />

      {tab === "cash-float" ? (
        <CashFloatPanel slug={slug} session={cashSession} card={cardTakings} currency={currency} onRefresh={loadCashFloat} />
      ) : (
        <>
          <HmsSectionIntro
            id="folio"
            meaning="money"
            art="page"
            title="How guest bills work"
            points={[
              "Each stay has a bill, called a folio. Room charges are added for you; you can add extras, discounts and payments.",
              "A bill can be split: some charges paid by the guest, others billed to their company.",
              "Voiding a charge or giving a discount may need a manager's PIN.",
            ]}
          />

          <form
            role="search"
            className="flex max-w-xl flex-col items-stretch gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <div className="min-w-0 flex-1">
              <label htmlFor="folio-search" className="mb-1 block text-sm font-medium text-slate-800">
                Find a bill
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
                <input
                  id="folio-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Bill number, confirmation code or guest name"
                  className={`${hmsInput} pl-10`}
                />
              </div>
            </div>
            <button type="submit" className={`${hmsButton.primary} w-full sm:w-auto ${focusRing}`}>
              Search
            </button>
          </form>

          {query.trim() ? (
            <FolioRowList
              title="Search results"
              description="Select a guest to open their bill."
              rows={hits}
              currency={currency}
              emptyTitle="No bills match"
              emptyText="Try a different guest name, bill number or confirmation code."
              onSelect={(id) => void loadFolio(id)}
            />
          ) : activeListLoading ? (
            <FolioRowListSkeleton />
          ) : (
            <FolioRowList
              title="Staying now or still to pay"
              description="Guests in the hotel, and bills with money still owed. Select one to open it."
              rows={activeList}
              currency={currency}
              emptyTitle="Nothing to settle right now"
              emptyText="No guests are staying and no bills have money owed. Search above to find an older bill."
              onSelect={(id) => void loadFolio(id)}
            />
          )}

          {payload ? (
            <div className="space-y-6">
              {savedAt ? <SavedCopyBanner fetchedAt={savedAt} /> : null}
              {pending.length ? (
                <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                  <p className="font-semibold">Made on this device, not synced yet</p>
                  <p className="mt-1">These are sent when the connection is back. The amount still to pay below includes them.</p>
                  <ul className="mt-3 space-y-1.5">
                    {pending.map((p) => (
                      <li key={p.clientRef} className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {p.label}
                          <NotSentYet />
                          {p.message ? <span className="block text-xs text-amber-900">{p.message}</span> : null}
                        </span>
                        {p.effect ? (
                          <span className="font-semibold tabular-nums">
                            {p.effect > 0 ? "+" : "−"}
                            {formatPricingAmount(Math.abs(p.effect), currency)}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <ExtraNightsNotice
                slug={slug}
                reservationId={payload.reservation.id}
                currency={currency}
                info={payload.extraNights}
                onConfirmed={() => void loadFolio(payload.reservation.id)}
              />
              <PaymentConfirmationBanner slug={slug} reservationId={payload.reservation.id} refreshKey={payload} />
              {payload.reservation.status === "checked_in" ? <CreditLimitBanner credit={payload.credit} currency={currency} /> : null}
              <RefundForm
                slug={slug}
                reservationId={payload.reservation.id}
                currency={currency}
                refundable={Math.max(0, -(payload.billing?.windows.find((w) => w.window === "guest")?.balance ?? payload.folio.balance))}
                onDone={() => void loadFolio(payload.reservation.id)}
              />
              <InvoiceActions
                slug={slug}
                reservationId={payload.reservation.id}
                isFinal={payload.reservation.status === "checked_out"}
                guestEmail={payload.reservation.guestEmail}
                guestPhone={payload.reservation.guestPhone}
              />
              <HmsStatStrip label={`Bill ${payload.reservation.folioNumber} in figures`}>
                <HmsStatTile label="Charges" value={formatPricingAmount(payload.folio.charges, currency)} icon={Receipt} meaning="money" hint="Everything added to the bill" />
                <HmsStatTile label="Paid and credited" value={formatPricingAmount(payload.folio.credits, currency)} icon={Banknote} meaning="money" hint="Taken off the bill so far" />
                <HmsStatTile
                  label="Still to pay"
                  value={formatPricingAmount(shownBalance, currency)}
                  icon={Wallet}
                  meaning="money"
                  hint={
                    PAYMENT_STATUS_LABEL[payload.folio.displayStatus as keyof typeof PAYMENT_STATUS_LABEL] ??
                    payload.folio.displayStatus
                  }
                />
                <HmsStatTile
                  label="Who owes what"
                  value={
                    <span className="block space-y-0.5 text-sm font-medium">
                      {(payload.billing?.windows ?? []).map((w) => (
                        <span key={w.window} className="flex justify-between gap-2">
                          <span className="truncate">{w.window === "guest" ? "Guest" : w.payerName}</span>
                          <span className="tabular-nums">{formatPricingAmount(w.balance, currency)}</span>
                        </span>
                      ))}
                    </span>
                  }
                  icon={Building2}
                  meaning="money"
                  hint="What each payer still owes"
                />
              </HmsStatStrip>

              <HmsCard
                id="folio-lines"
                icon={Receipt}
                meaning="money"
                title={`Bill ${payload.reservation.folioNumber}`}
                description={
                  <>
                    Booking {payload.reservation.confirmationCode} · {words(payload.reservation.status)}
                  </>
                }
              >
                <HmsFilterChips
                  label="Show lines for"
                  meaning="money"
                  options={[
                    { value: "all" as const, label: "Whole bill", count: payload.folio.lines.length },
                    ...(payload.billing?.windows ?? []).map((w) => ({
                      value: w.window,
                      label: w.window === "guest" ? "Guest" : `${WINDOW_LABEL[w.window]}: ${w.payerName}`,
                      count: payload.folio.lines.filter((l) => l.split_leg === w.window).length,
                    })),
                  ]}
                  value={legFilter}
                  onChange={setLegFilter}
                />
                <FolioLineTable
                  lines={lines}
                  currency={currency}
                  slug={slug}
                  onVoid={() => void loadFolio(reservationId)}
                  voidLine={voidLine}
                  pendingVoids={pendingVoids}
                  onTransfer={(lineId) => void transferCharge(lineId)}
                  onReassignSplitLeg={(lineIds, leg) => void reassignSplitLeg(lineIds, leg)}
                  windows={payload.billing?.windows ?? []}
                />
              </HmsCard>

              <TravelAgentCard
                key={`${payload.reservation.id}-${payload.agent?.id ?? "none"}`}
                slug={slug}
                reservationId={payload.reservation.id}
                currency={currency}
                agent={payload.agent ?? null}
                editable={payload.reservation.status === "checked_in" || payload.reservation.status === "confirmed"}
                onChanged={() => void loadFolio(payload.reservation.id)}
              />

              <CreditLimitCard
                key={`${payload.reservation.id}-${payload.credit?.stayLimit ?? "default"}`}
                slug={slug}
                reservationId={payload.reservation.id}
                currency={currency}
                credit={payload.credit}
                editable={payload.reservation.status === "checked_in" || payload.reservation.status === "confirmed"}
                onChanged={() => void loadFolio(payload.reservation.id)}
              />

              <CashOnlySwitch
                key={`cash-only-${payload.reservation.id}`}
                slug={slug}
                reservationId={payload.reservation.id}
                editable={payload.reservation.status === "checked_in" || payload.reservation.status === "confirmed"}
              />

              <FolioWindowsPanel
                slug={slug}
                reservationId={payload.reservation.id}
                currency={currency}
                windows={payload.billing?.windows ?? []}
                editable={payload.reservation.status === "checked_in" || payload.reservation.status === "confirmed"}
                onChanged={() => void loadFolio(payload.reservation.id)}
              />

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="space-y-6">
                  <HmsCard id="folio-charge" icon={Plus} meaning="money" title="Add a charge" description="For extras such as room service, laundry or minibar.">
                    <form onSubmit={postCharge} className="space-y-4">
                      <F id="charge-description" label="What it's for">
                        <input id="charge-description" name="description" required className={hmsInput} />
                      </F>
                      <F id="charge-amount" label={`Amount (${currency})`}>
                        <input id="charge-amount" name="amount" type="number" step="0.01" min="0.01" required className={hmsInput} />
                      </F>
                      <F id="charge-department" label="Department" optional hint="For example: restaurant, spa or laundry.">
                        <input id="charge-department" name="department" aria-describedby="charge-department-hint" className={hmsInput} />
                      </F>
                      <LegSelect id="charge-leg" windows={payload.billing?.windows ?? []} />
                      <button type="submit" className={`${hmsButton.primary} w-full sm:w-auto ${focusRing}`}>
                        Add charge
                      </button>
                    </form>
                  </HmsCard>
                  <HmsCard id="folio-discount" icon={Percent} meaning="money" title="Give a discount">
                    <form onSubmit={applyDiscount} className="space-y-4">
                      <F id="discount-description" label="Reason for the discount">
                        <input id="discount-description" name="description" required className={hmsInput} />
                      </F>
                      <F id="discount-amount" label={`Amount (${currency})`}>
                        <input id="discount-amount" name="amount" type="number" step="0.01" min="0.01" required className={hmsInput} />
                      </F>
                      <LegSelect id="discount-leg" windows={payload.billing?.windows ?? []} />
                      <F id="discount-pin" label="Manager PIN" optional hint="Needed if you're not a manager or admin.">
                        <input id="discount-pin" name="managerPin" type="password" autoComplete="off" aria-describedby="discount-pin-hint" className={hmsInput} />
                      </F>
                      <button type="submit" className={`${hmsButton.secondary} w-full sm:w-auto ${focusRing}`}>
                        Give discount
                      </button>
                    </form>
                  </HmsCard>
                </div>
                <div className="space-y-6">
                  <HmsCard
                    id="folio-payment"
                    icon={Banknote}
                    meaning="money"
                    title="Take a payment"
                    description={
                      offlineState.online
                        ? undefined
                        : series.left > 0
                          ? `No connection. Cash or card machine is kept on this device and synced later. Receipt numbers left on this device: ${series.left}.`
                          : "No connection, and this device has no receipt numbers saved. The payment is kept and synced later; print the receipt once it has synced."
                    }
                  >
                    {payWait ? (
                      <PaymentConfirmationWait
                        slug={slug}
                        place="guest_bill"
                        initial={payWait.status}
                        busy={payWaitBusy}
                        serverError={payWait.error}
                        onGoAhead={(fields) => void resendWaitingPayment(fields)}
                        onBack={() => setPayWait(null)}
                      />
                    ) : null}
                    <form onSubmit={postPayment} className="space-y-4" hidden={Boolean(payWait)}>
                      <F id="payment-amount" label={`Amount (${currency})`}>
                        <input id="payment-amount" name="amount" type="number" step="0.01" min="0.01" required className={hmsInput} />
                      </F>
                      <F id="payment-method" label="How they paid">
                        <select id="payment-method" name="method" required className={hmsInput} value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                          <option value="cash">Cash</option>
                          <option value="pos">Card machine (POS)</option>
                          <option value="transfer">Bank transfer</option>
                          <option value="direct_bill">Direct bill</option>
                        </select>
                      </F>
                      <PosTerminalSelect slug={slug} method={payMethod} value={payTerminal} onChange={setPayTerminal} id="payment-terminal" />
                      <LegSelect id="payment-leg" paying windows={payload.billing?.windows ?? []} />
                      <F id="payment-reference" label="Receipt or reference" optional>
                        <input id="payment-reference" name="reference" className={hmsInput} />
                      </F>
                      <button type="submit" className={`${hmsButton.primary} w-full sm:w-auto ${focusRing}`}>
                        Record payment
                      </button>
                    </form>
                  </HmsCard>
                  <FolioLoyaltyCard
                    slug={slug}
                    reservationId={reservationId}
                    currency={currency}
                    version={payload}
                    onPaid={() => {
                      void loadFolio(reservationId);
                      void loadActiveList();
                      router.refresh();
                    }}
                  />
                  <HmsCard id="folio-fx-payment" icon={Coins} meaning="money" title="Take a payment in another currency">
                    <form onSubmit={postFxPayment} className="space-y-4">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <F id="fx-amount" label="Amount received">
                          <input id="fx-amount" name="originalAmount" type="number" step="0.01" min="0.01" required className={hmsInput} />
                        </F>
                        <F id="fx-currency" label="Currency" hint="Three letters, such as USD.">
                          <input id="fx-currency" name="originalCurrency" maxLength={3} required aria-describedby="fx-currency-hint" className={hmsInput} />
                        </F>
                      </div>
                      <F id="fx-rate" label={`Exchange rate to ${currency}`}>
                        <input id="fx-rate" name="fxRate" type="number" step="0.0001" min="0.0001" required className={hmsInput} />
                      </F>
                      <F id="fx-method" label="How they paid">
                        <select id="fx-method" name="method" required className={hmsInput} value={fxMethod} onChange={(e) => setFxMethod(e.target.value)}>
                          <option value="cash">Cash</option>
                          <option value="pos">Card machine (POS)</option>
                          <option value="direct_bill">Direct bill</option>
                        </select>
                      </F>
                      <PosTerminalSelect slug={slug} method={fxMethod} value={fxTerminal} onChange={setFxTerminal} id="fx-terminal" name="posTerminalId" />
                      <LegSelect id="fx-leg" paying windows={payload.billing?.windows ?? []} />
                      <F id="fx-reference" label="Receipt or reference" optional>
                        <input id="fx-reference" name="reference" className={hmsInput} />
                      </F>
                      <button type="submit" className={`${hmsButton.secondary} w-full sm:w-auto ${focusRing}`}>
                        Record payment
                      </button>
                    </form>
                  </HmsCard>
                </div>
              </div>

              <CorporateBillingForm slug={slug} reservationId={reservationId} payload={payload} onSaved={() => void loadFolio(reservationId)} />
            </div>
          ) : loading ? (
            <FolioSkeleton />
          ) : null}
        </>
      )}
    </HmsPage>
  );
}

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2";

const words = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** A labelled field; native `required` keeps the browser's own per-field messages. */
function F(props: { id: string; label: string; hint?: string; optional?: boolean; children: React.ReactNode }) {
  return <HmsField {...props} />;
}

function LegSelect({ id, paying = false, windows }: { id: string; paying?: boolean; windows: WindowSummary[] }) {
  const options = windows.length ? windows : [{ window: "guest" as const, payerName: "the guest" }];
  return (
    <F
      id={id}
      label={paying ? "Pays off the part owed by" : "Who pays this"}
      hint={paying ? "Which payer's part this payment settles." : "Leave it to the bill's rules, or pick a payer for this one line."}
    >
      <select id={id} name="splitLeg" aria-describedby={`${id}-hint`} className={hmsInput}>
        {paying ? null : <option value="">As the bill&apos;s rules say</option>}
        {options.map((w) => (
          <option key={w.window} value={w.window}>
            {w.window === "guest" ? "The guest" : `${WINDOW_LABEL[w.window]}: ${w.payerName}`}
          </option>
        ))}
      </select>
    </F>
  );
}

const sk = "bg-slate-200";

function FolioSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <Skeleton className={`h-5 w-48 ${sk}`} />
            <Skeleton className={`h-4 w-56 ${sk}`} />
          </div>
          <div className="space-y-2 text-right">
            <Skeleton className={`ml-auto h-3 w-20 ${sk}`} />
            <Skeleton className={`ml-auto h-7 w-28 ${sk}`} />
            <Skeleton className={`ml-auto h-3 w-24 ${sk}`} />
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className={`h-8 w-16 rounded-md ${sk}`} />
          ))}
        </div>
        <div className="mt-4 rounded-xl border border-slate-100">
          <div className="flex gap-8 border-b border-slate-100 bg-slate-50 px-4 py-3">
            {["Date", "Description", "Leg", "Amount"].map((label) => (
              <Skeleton key={label} className={`h-3 w-16 ${sk}`} />
            ))}
          </div>
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-8 px-4 py-3">
                <Skeleton className={`h-4 w-28 ${sk}`} />
                <Skeleton className={`h-4 w-48 ${sk}`} />
                <Skeleton className={`h-4 w-12 ${sk}`} />
                <Skeleton className={`ml-auto h-4 w-20 ${sk}`} />
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5 space-y-3">
        <Skeleton className={`h-4 w-40 ${sk}`} />
        <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
        <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
        <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5 space-y-3">
          <Skeleton className={`h-4 w-28 ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-24 rounded-md ${sk}`} />
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5 space-y-3">
          <Skeleton className={`h-4 w-32 ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-full rounded-md ${sk}`} />
          <Skeleton className={`h-10 w-24 rounded-md ${sk}`} />
        </div>
      </div>
    </div>
  );
}

const STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "blue"> = {
  checked_in: "blue",
  checked_out: "slate",
};

function FolioRowList({
  title,
  description,
  rows,
  currency,
  emptyTitle,
  emptyText,
  onSelect,
}: {
  title: string;
  description?: string;
  rows: SearchHit[];
  currency: string;
  emptyTitle: string;
  emptyText: string;
  onSelect: (reservationId: string) => void;
}) {
  return (
    <HmsCard
      id="folio-list"
      icon={Receipt}
      meaning="money"
      title={
        <>
          {title}
          {rows.length > 0 ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">{rows.length}</span> : null}
        </>
      }
      description={rows.length > 0 ? description : undefined}
      flush
    >
      {rows.length === 0 ? (
        <HmsEmptyState bare art="page" meaning="money" title={emptyTitle} description={emptyText} />
      ) : (
        <>
        <ul className="divide-y divide-slate-100 md:hidden">
          {rows.map((h) => (
            <li key={h.reservationId}>
              <button
                type="button"
                onClick={() => onSelect(h.reservationId)}
                className={`block w-full space-y-3 p-4 text-left transition-colors hover:bg-emerald-50/40 ${focusRing}`}
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-900">
                      {h.guestName}
                      <span className="sr-only">: open bill {h.folioNumber}</span>
                    </span>
                    <span className="block truncate text-xs text-slate-600">{h.confirmationCode}</span>
                  </span>
                  <HmsPill tone={STATUS_TONE[h.status] ?? "slate"}>{STATUS_LABEL[h.status] ?? words(h.status)}</HmsPill>
                </span>
                <span className="grid grid-cols-3 gap-3 rounded-xl bg-slate-50 p-3 text-sm">
                  <span>
                    <span className="block text-xs font-medium text-slate-600">Room</span>
                    <span className="mt-0.5 block text-slate-900">{h.roomCode ? h.roomCode : <Nothing />}</span>
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-slate-600">Bill number</span>
                    <span className="mt-0.5 block truncate font-mono text-xs text-slate-900">{h.folioNumber}</span>
                  </span>
                  <span className="text-right">
                    <span className="block text-xs font-medium text-slate-600">Still to pay</span>
                    <span className="mt-0.5 block">
                      {h.balance != null ? (
                        <span className={`font-semibold tabular-nums ${h.balance > 0 ? "text-red-700" : "text-emerald-700"}`}>
                          {formatPricingAmount(h.balance, currency)}
                          {h.balance <= 0 ? <span className="sr-only"> (settled)</span> : null}
                        </span>
                      ) : (
                        <Nothing />
                      )}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-slate-50 text-sm text-slate-700">
              <tr>
                <th scope="col" className="py-3 pl-5 pr-4 font-semibold">Guest</th>
                <th scope="col" className="py-3 pr-4 font-semibold">Room</th>
                <th scope="col" className="py-3 pr-4 font-semibold">Bill number</th>
                <th scope="col" className="py-3 pr-4 text-right font-semibold">Still to pay</th>
                <th scope="col" className="py-3 pr-5 text-right font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((h) => (
                <tr
                  key={h.reservationId}
                  className="cursor-pointer transition-colors hover:bg-emerald-50/40"
                  onClick={() => onSelect(h.reservationId)}
                >
                  <td className="py-3 pl-5 pr-4">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelect(h.reservationId);
                        }}
                        className={`truncate rounded text-left font-medium text-slate-900 hover:text-blue-700 hover:underline ${focusRing}`}
                      >
                        {h.guestName}
                        <span className="sr-only">: open bill {h.folioNumber}</span>
                      </button>
                      <p className="truncate text-xs text-slate-600">{h.confirmationCode}</p>
                    </div>
                  </td>
                  <td className="py-3 pr-4 text-slate-700">{h.roomCode ? `Room ${h.roomCode}` : <Nothing />}</td>
                  <td className="py-3 pr-4 font-mono text-xs text-slate-700">{h.folioNumber}</td>
                  <td className="py-3 pr-4 text-right">
                    {h.balance != null ? (
                      <span className={`font-semibold tabular-nums ${h.balance > 0 ? "text-red-700" : "text-emerald-700"}`}>
                        {formatPricingAmount(h.balance, currency)}
                        {h.balance <= 0 ? <span className="sr-only"> (settled)</span> : null}
                      </span>
                    ) : (
                      <Nothing />
                    )}
                  </td>
                  <td className="py-3 pr-5 text-right">
                    <HmsPill tone={STATUS_TONE[h.status] ?? "slate"}>{STATUS_LABEL[h.status] ?? words(h.status)}</HmsPill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </HmsCard>
  );
}

function Nothing() {
  return (
    <span className="text-slate-600">
      <span aria-hidden>—</span>
      <span className="sr-only">None</span>
    </span>
  );
}

function FolioRowListSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-hidden>
      <div className="flex gap-8 border-b border-slate-100 px-5 py-3">
        {["Guest", "Room", "Folio", "Balance", "Status"].map((label) => (
          <Skeleton key={label} className="h-3 w-14 bg-slate-200" />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-32 bg-slate-200" />
              <Skeleton className="h-3 w-20 bg-slate-200" />
            </div>
            <Skeleton className="ml-auto h-4 w-20 bg-slate-200" />
          </div>
        ))}
      </div>
    </div>
  );
}

function FolioLineTable({
  lines,
  currency,
  slug,
  onVoid,
  voidLine,
  pendingVoids,
  onTransfer,
  onReassignSplitLeg,
  windows,
}: {
  lines: FolioLineRow[];
  currency: string;
  slug: string;
  onVoid: () => void;
  /** Sends the void through the shared write path; true when it was taken or kept on the device. */
  voidLine: (line: FolioLineRow, reason: string, managerPin: string) => Promise<boolean>;
  /** Lines with a void made on this device that has not synced yet. */
  pendingVoids: Set<string>;
  onTransfer: (lineId: string) => void;
  onReassignSplitLeg: (lineIds: string[], splitLeg: FolioSplitLeg) => void;
  windows: WindowSummary[];
}) {
  const [voidTarget, setVoidTarget] = useState<FolioLineRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidPin, setVoidPin] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const movable = lines.filter((l) => !l.voided_at && (l.kind === "charge" || l.kind === "discount"));
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const moveSelected = (leg: FolioSplitLeg) => {
    onReassignSplitLeg([...selectedIds], leg);
    setSelectedIds(new Set());
  };

  const closeVoidDialog = () => {
    setVoidTarget(null);
    setVoidReason("");
    setVoidPin("");
  };

  const submitVoid = async () => {
    if (!voidTarget || !voidReason.trim()) return;
    setVoiding(true);
    try {
      const ok = await voidLine(voidTarget, voidReason.trim(), voidPin.trim());
      if (!ok) return;
      closeVoidDialog();
      onVoid();
    } finally {
      setVoiding(false);
    }
  };

  return (
    <>
    {selectedIds.size > 0 ? (
      <div className="mt-4 flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm sm:flex-row sm:flex-wrap sm:items-center [&>button]:w-full sm:[&>button]:w-auto" role="status">
        <span className="font-medium text-emerald-900">
          {selectedIds.size} line{selectedIds.size === 1 ? "" : "s"} selected
        </span>
        {(windows.length ? windows : [{ window: "guest" as const, payerName: "Guest" }]).map((w) => (
          <button key={w.window} type="button" className={`${hmsButton.secondary} px-3 py-1.5 ${focusRing}`} onClick={() => moveSelected(w.window)}>
            {w.window === "guest" ? "Guest" : w.payerName} pays these
          </button>
        ))}
        <button type="button" className={`${hmsButton.quiet} sm:ml-auto ${focusRing}`} onClick={() => setSelectedIds(new Set())}>
          Clear selection
        </button>
      </div>
    ) : movable.length > 0 ? (
      <p className="mt-4 text-sm text-slate-600">
        To move charges to another payer by hand, tick them and choose who pays. To split the bill for good, add a payer
        under Who pays and choose where charges go.
      </p>
    ) : null}
    {lines.length === 0 ? (
      <HmsEmptyState bare art="page" meaning="money" title="Nothing on this bill yet" description="Charges, discounts and payments will be listed here as they're added." />
    ) : (
      <>
      <ul className="mt-3 space-y-3 md:hidden">
        {lines.map((l) => {
          const canMove = !l.voided_at && (l.kind === "charge" || l.kind === "discount");
          return (
            <li key={l.id} className={`rounded-2xl border p-4 ${l.voided_at ? "border-slate-200 bg-slate-50 text-slate-600" : "border-slate-200 bg-white text-slate-800"}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  {canMove ? (
                    <input
                      type="checkbox"
                      className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-400 accent-emerald-700"
                      checked={selectedIds.has(l.id)}
                      onChange={() => toggleSelected(l.id)}
                      aria-label={`Select ${l.description ?? l.kind} to choose who pays`}
                    />
                  ) : null}
                  <div className="min-w-0">
                    <p className={`font-semibold text-slate-900 ${l.voided_at ? "line-through" : ""}`}>{l.description ?? words(l.kind)}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{new Date(l.created_at).toLocaleString("en-GB")}</p>
                  </div>
                </div>
                <p className={`shrink-0 text-base font-semibold tabular-nums text-slate-900 ${l.voided_at ? "line-through" : ""}`}>
                  {formatPricingAmount(l.amount, currency)}
                </p>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-700">
                <span>Paid by {l.split_leg === "company" ? "Company" : "Guest"}</span>
                {l.voided_at ? <HmsPill tone="red">Voided</HmsPill> : pendingVoids.has(l.id) ? <><HmsPill tone="red">Void waiting</HmsPill><NotSentYet /></> : null}
              </div>
              {!l.voided_at && !pendingVoids.has(l.id) && l.kind === "charge" ? (
                <div className="mt-3 grid grid-cols-2 gap-2 *:w-full">
                  <button type="button" className={`${hmsButton.small} ${focusRing}`} onClick={() => onTransfer(l.id)}>
                    Transfer<span className="sr-only"> {l.description ?? "charge"}</span>
                  </button>
                  <button type="button" className={`${hmsButton.danger} border border-red-100 py-1.5 ${focusRing}`} onClick={() => setVoidTarget(l)}>
                    Void<span className="sr-only"> {l.description ?? "charge"}</span>
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <caption className="sr-only">Lines on this bill</caption>
          <thead className="bg-slate-50 text-left text-sm text-slate-700">
            <tr>
              <th scope="col" className="w-10 px-3 py-2.5">
                <span className="sr-only">Select</span>
              </th>
              <th scope="col" className="py-2.5 pr-4 font-semibold">Date</th>
              <th scope="col" className="py-2.5 pr-4 font-semibold">What for</th>
              <th scope="col" className="py-2.5 pr-4 font-semibold">Paid by</th>
              <th scope="col" className="py-2.5 pr-4 text-right font-semibold">Amount</th>
              <th scope="col" className="py-2.5 pr-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => {
              const canMove = !l.voided_at && (l.kind === "charge" || l.kind === "discount");
              return (
                <tr key={l.id} className={l.voided_at ? "bg-slate-50 text-slate-600" : "text-slate-800"}>
                  <td className="px-3 py-2.5">
                    {canMove ? (
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-400 accent-emerald-700"
                        checked={selectedIds.has(l.id)}
                        onChange={() => toggleSelected(l.id)}
                        aria-label={`Select ${l.description ?? l.kind} to choose who pays`}
                      />
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-slate-700">{new Date(l.created_at).toLocaleString("en-GB")}</td>
                  <td className="py-2.5 pr-4">
                    <span className={l.voided_at ? "line-through" : ""}>{l.description ?? words(l.kind)}</span>
                    {l.voided_at ? (
                      <span className="ml-2">
                        <HmsPill tone="red">Voided</HmsPill>
                      </span>
                    ) : pendingVoids.has(l.id) ? (
                      <span className="ml-2">
                        <HmsPill tone="red">Void waiting</HmsPill>
                        <NotSentYet />
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">{l.split_leg === "company" ? "Company" : "Guest"}</td>
                  <td className={`py-2.5 pr-4 text-right font-medium tabular-nums ${l.voided_at ? "line-through" : ""}`}>
                    {formatPricingAmount(l.amount, currency)}
                  </td>
                  <td className="py-2.5 pr-3 text-right">
                    {!l.voided_at && !pendingVoids.has(l.id) && l.kind === "charge" ? (
                      <div className="flex justify-end gap-1">
                        <button type="button" className={`${hmsButton.quiet} ${focusRing}`} onClick={() => onTransfer(l.id)}>
                          Transfer<span className="sr-only"> {l.description ?? "charge"}</span>
                        </button>
                        <button type="button" className={`${hmsButton.danger} py-1.5 ${focusRing}`} onClick={() => setVoidTarget(l)}>
                          Void<span className="sr-only"> {l.description ?? "charge"}</span>
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </>
    )}

    <Dialog open={Boolean(voidTarget)} onOpenChange={(open) => { if (!open) closeVoidDialog(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Void this charge?</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {voidTarget ? (
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-800">
              {voidTarget.description ?? words(voidTarget.kind)}: {formatPricingAmount(voidTarget.amount, currency)}
            </p>
          ) : null}
          <F id="void-reason" label="Why is it being voided?" hint="This is saved with the bill so others can see why.">
            <textarea
              id="void-reason"
              autoFocus
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              aria-describedby="void-reason-hint"
              className={`${hmsInput} min-h-18`}
            />
          </F>
          <F id="void-pin" label="Manager PIN" optional hint="Needed if you're not a manager or admin.">
            <input
              id="void-pin"
              type="password"
              autoComplete="off"
              value={voidPin}
              onChange={(e) => setVoidPin(e.target.value)}
              aria-describedby="void-pin-hint"
              className={hmsInput}
            />
          </F>
        </div>
        <DialogFooter>
          <button type="button" className={`${hmsButton.secondary} ${focusRing}`} onClick={closeVoidDialog} disabled={voiding}>
            Keep charge
          </button>
          <button
            type="button"
            className={`inline-flex items-center justify-center gap-2 rounded-xl bg-red-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
            disabled={voiding || !voidReason.trim()}
            onClick={() => void submitVoid()}
          >
            {voiding ? "Voiding…" : "Void charge"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

function CorporateBillingForm({
  slug,
  reservationId,
  payload,
  onSaved,
}: {
  slug: string;
  reservationId: string;
  payload: FolioPayload;
  onSaved: () => void;
}) {
  const [contactPhone, setContactPhone] = useState<string | undefined>(payload.reservation.billToContactPhone ?? undefined);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const res = await fetch("/api/hotel/folio/reservation", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        reservationId,
        billToAccount: fd.get("billToAccount") || null,
        poNumber: fd.get("poNumber") || null,
        billToContactName: fd.get("billToContactName") || null,
        billToContactPhone: contactPhone || null,
        billToContactEmail: fd.get("billToContactEmail") || null,
        folioSplitNotes: fd.get("folioSplitNotes") || null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not save billing details", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Billing details saved");
    onSaved();
  };

  return (
    <HmsCard id="folio-company-billing" icon={Building2} meaning="money" title="Company billing" description="Fill this in when a company is paying for some or all of the stay. Travel agents have their own card.">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <F id="bill-to-account" label="Company account" optional>
            <input id="bill-to-account" name="billToAccount" defaultValue={payload.reservation.billToAccount ?? ""} className={hmsInput} />
          </F>
          <F id="po-number" label="Purchase order (PO) number" optional>
            <input id="po-number" name="poNumber" defaultValue={payload.reservation.poNumber ?? ""} className={hmsInput} />
          </F>
          <F id="bill-to-contact-name" label="Billing contact name" optional>
            <input id="bill-to-contact-name" name="billToContactName" defaultValue={payload.reservation.billToContactName ?? ""} className={hmsInput} />
          </F>
          <F id="bill-to-contact-phone" label="Billing contact phone" optional>
            <PhoneInput
              id="bill-to-contact-phone"
              international
              defaultCountry="NG"
              value={contactPhone}
              onChange={(v) => setContactPhone(v)}
              placeholder="Phone number"
              className="phone-input-wrapper !rounded-xl"
              style={{ ["--PhoneInputCountryFlag-height" as string]: "1.1em" }}
            />
          </F>
          <F id="bill-to-contact-email" label="Billing contact email" optional>
            <input id="bill-to-contact-email" name="billToContactEmail" type="email" defaultValue={payload.reservation.billToContactEmail ?? ""} className={hmsInput} />
          </F>
        </div>
        <F id="split-notes" label="Notes on splitting the bill" optional>
          <input id="split-notes" name="folioSplitNotes" defaultValue={payload.reservation.folioSplitNotes ?? ""} className={hmsInput} />
        </F>
        <button type="submit" className={`${hmsButton.secondary} ${focusRing}`}>
          Save company billing
        </button>
      </form>
    </HmsCard>
  );
}

function CashFloatPanel({
  slug,
  session,
  card,
  currency,
  onRefresh,
}: {
  slug: string;
  session: Record<string, unknown> | null;
  card: CardTakings | null;
  currency: string;
  onRefresh: () => void;
}) {
  const open = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const res = await fetch("/api/hotel/folio/cash-float", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, action: "open", openingBalance: Number(fd.get("openingBalance")) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not open cash float", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Cash float opened");
    onRefresh();
  };

  const close = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const res = await fetch("/api/hotel/folio/cash-float", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        action: "close",
        closingBalance: Number(fd.get("closingBalance")),
        cardReported: String(fd.get("cardReported") ?? "").trim() ? Number(fd.get("cardReported")) : undefined,
        notes: fd.get("notes") || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not close cash float", data.error ?? "Try again.");
      return;
    }
    const money = (n: number) => formatPricingAmount(Math.abs(n), currency);
    const cashNote = Math.abs(data.variance ?? 0) < 0.01 ? "The cash matches." : `The cash is ${money(data.variance)} ${data.variance > 0 ? "over" : "short"}.`;
    const cardNote =
      data.cardVariance == null
        ? ""
        : Math.abs(data.cardVariance) < 0.01
          ? " The card machine matches."
          : ` The card machine is ${money(data.cardVariance)} ${data.cardVariance > 0 ? "over" : "short"}.`;
    toastSuccess("Cash float closed", `${cashNote}${cardNote}`);
    onRefresh();
  };

  return (
    <div className="max-w-xl">
      <HmsCard
        id="cash-float"
        icon={Coins}
        meaning="money"
        title="Cash float"
        description="Count the cash in the till when your shift starts and again when it ends."
        actions={session ? <HmsPill tone="green">Open</HmsPill> : <HmsPill>Closed</HmsPill>}
      >
        {session ? (
          <div className="space-y-4">
            <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-slate-800">
              Opened {new Date(session.opened_at as string).toLocaleString("en-GB")} with {String(session.opening_balance)} in the till.
            </p>
            <form onSubmit={close} className="space-y-4">
              <F id="closing-balance" label="Cash counted now" hint="Count every note and coin in the till.">
                <input id="closing-balance" name="closingBalance" type="number" step="0.01" required aria-describedby="closing-balance-hint" className={hmsInput} />
              </F>
              <F
                id="card-reported"
                label="Card machine end-of-day total"
                optional
                hint={
                  card
                    ? `From the machine's end-of-day report. The HMS recorded ${formatPricingAmount(card.total, currency)} since the float was opened: ${formatPricingAmount(card.bills, currency)} on bills, ${formatPricingAmount(card.deposits, currency)} in deposits and ${formatPricingAmount(card.restaurant, currency)} at the restaurant, less ${formatPricingAmount(card.refunds, currency)} given back.`
                    : "From the machine's end-of-day report, to check it against the card payments recorded."
                }
              >
                <input id="card-reported" name="cardReported" type="number" step="0.01" min="0" aria-describedby="card-reported-hint" className={hmsInput} />
              </F>
              <F id="float-notes" label="Notes" optional>
                <input id="float-notes" name="notes" className={hmsInput} />
              </F>
              <button type="submit" className={`${hmsButton.primary} ${focusRing}`}>
                Close the float
              </button>
            </form>
          </div>
        ) : (
          <form onSubmit={open} className="space-y-4">
            <F id="opening-balance" label="Cash in the till now" hint="Count every note and coin before you start.">
              <input id="opening-balance" name="openingBalance" type="number" step="0.01" min="0" required aria-describedby="opening-balance-hint" className={hmsInput} />
            </F>
            <button type="submit" className={`${hmsButton.primary} ${focusRing}`}>
              Open the float
            </button>
          </form>
        )}
      </HmsCard>
    </div>
  );
}
