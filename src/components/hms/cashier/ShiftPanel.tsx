"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, ArrowUpFromLine, Landmark, Lock, PlayCircle, Printer } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, HmsCard, HmsEmptyState, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { PinField, cashierApi, dateTime, fmt } from "@/components/hms/cashier/cashier-ui";
import { checkVariance, countTotal } from "@/lib/hms/cashier/shared";
import type { ShiftFigures } from "@/lib/hms/cashier/shifts";
import type { CashierSettings } from "@/lib/hms/cashier/settings";
import { useFreshFigures, useOnReturn } from "@/components/hms/shifts/use-fresh-figures";

type Handover = { sessionId: string; closedAt: string; closedByName: string; amount: number } | null;
const KIND_LABEL = { paid_in: "Paid in", paid_out: "Paid out", drop: "Cash drop" } as const;

/**
 * The cashier's shift: open it with a float (the last cashier's closing float is offered), record paid-ins,
 * paid-outs and drops, then close it by counting the drawer note by note. The system compares the count with what
 * should be there; a gap beyond the hotel's tolerance needs a reason and is flagged for a manager.
 */
export function ShiftPanel({
  slug,
  currency,
  settings,
  shift,
  handover,
  suggestedFloat,
  compact = false,
  place = "cashier",
  sharedDeskDrawer = false,
  deskDrawerHolder = null,
  cashUpHref,
}: {
  slug: string;
  currency: string;
  settings: CashierSettings;
  shift: ShiftFigures | null;
  handover: Handover;
  suggestedFloat: number;
  compact?: boolean;
  /** Where the shift is worked: the front desk can share one drawer (hotel setting). */
  place?: "desk" | "cashier" | "events";
  sharedDeskDrawer?: boolean;
  /** Someone else has the desk's shared drawer open. */
  deskDrawerHolder?: string | null;
  /** The printable cash-up page for this shift. */
  cashUpHref?: string;
}) {
  const { updating, refresh, reload } = useFreshFigures();
  const [dialog, setDialog] = useState<null | "open" | "close" | "event">(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  // Open
  const [float, setFloat] = useState(String(suggestedFloat || ""));
  const [fromHandover, setFromHandover] = useState(Boolean(handover));

  // Event
  const [kind, setKind] = useState<"paid_in" | "paid_out" | "drop">("paid_out");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");

  // Close
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [loose, setLoose] = useState("");
  const [cardReported, setCardReported] = useState("");
  const [transferReported, setTransferReported] = useState("");
  const [tickCard, setTickCard] = useState(false);
  const [tickTransfer, setTickTransfer] = useState(false);
  const [varianceReason, setVarianceReason] = useState("");
  const [notes, setNotes] = useState("");
  const [pin, setPin] = useState("");

  const counted = useMemo(() => countTotal(Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v) || 0])), Number(loose) || 0), [counts, loose]);
  const check = shift ? checkVariance(counted, shift.cash.expected, settings.varianceTolerance) : null;

  // Payments taken on another screen or by a colleague change these figures, so coming back loads them again.
  // The small check first keeps a dropped connection from turning the reload into an error page.
  useOnReturn(async () => {
    if (dialog || busy || updating) return;
    const res = await fetch(`/api/hotel/cashier/shift?slug=${encodeURIComponent(slug)}&place=${place}`).catch(() => null);
    if (res?.ok) reload();
  });

  function close() {
    setDialog(null);
    setError("");
  }

  async function openShift() {
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/shift", "POST", { slug, action: "open", place, openingBalance: Number(float) || 0, carriedFromSessionId: fromHandover && handover && Number(float) === handover.amount ? handover.sessionId : null });
    setBusy(false);
    if (res.error) return setError(res.error);
    close();
    setNotice("Shift open. You can record payments now.");
    refresh();
  }

  async function recordEvent() {
    setBusy(true);
    setError("");
    const res = await cashierApi("/api/hotel/cashier/shift", "POST", { slug, action: "event", kind, amount: Number(amount), reason });
    setBusy(false);
    if (res.error) return setError(res.error);
    close();
    setAmount("");
    setReason("");
    const answer = res.data as { held?: boolean; message?: string } | null | undefined;
    setNotice(answer?.held ? `${answer.message ?? "Sent to the general manager."} Don't hand over the cash yet.` : `${KIND_LABEL[kind]} recorded.`);
    refresh();
  }

  async function closeShift() {
    setBusy(true);
    setError("");
    const res = await cashierApi<{ variance: number; flagged: boolean; counted: number; expected: number }>("/api/hotel/cashier/shift", "POST", {
      slug,
      action: "close",
      denominations: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Math.max(0, Math.floor(Number(v) || 0))])),
      other: Number(loose) || 0,
      cardReported: cardReported === "" ? null : Number(cardReported),
      transferReported: transferReported === "" ? null : Number(transferReported),
      tickCard,
      tickTransfer,
      varianceReason: varianceReason.trim() || undefined,
      notes: notes.trim() || undefined,
      approvalPin: pin || undefined,
    });
    setBusy(false);
    if (res.error || !res.data) return setError(res.error ?? "Couldn't close the shift.");
    close();
    setCounts({});
    setLoose("");
    setPin("");
    setNotice(res.data.flagged ? `Shift closed. The count was ${res.data.variance < 0 ? "short" : "over"} by ${fmt(Math.abs(res.data.variance), currency)}, so a manager will review it.` : "Shift closed and locked. The count matched.");
    refresh();
  }

  const f = shift?.cash;

  return (
    <HmsCard
      id="shift"
      title="My shift"
      icon={Landmark}
      meaning="money"
      description={
        shift
          ? `Open since ${dateTime(shift.shift.opened_at)}${shift.shift.desk_drawer ? " · the desk's shared drawer" : ""}`
          : deskDrawerHolder
            ? `${deskDrawerHolder} has the desk's shared drawer open. Payments you take go into it.`
            : "No shift open. Payments can't be recorded until you open one."
      }
      actions={
        shift ? (
          <>
            {cashUpHref ? (
              <Link href={cashUpHref} className={hmsButton.secondary}><Printer className="h-4 w-4" aria-hidden /> Print cash-up</Link>
            ) : null}
            <button type="button" className={hmsButton.secondary} disabled={updating} onClick={() => setDialog("event")}>Paid in / out / drop</button>
            <button type="button" className={hmsButton.primary} disabled={updating} onClick={() => setDialog("close")}><Lock className="h-4 w-4" aria-hidden /> Close shift</button>
          </>
        ) : deskDrawerHolder ? null : (
          <button type="button" className={hmsButton.primary} disabled={updating} onClick={() => {
            // The page refreshes after a close, so start from the float just handed over, not the first load's.
            setFromHandover(Boolean(handover));
            setFloat(String(handover ? handover.amount : suggestedFloat || ""));
            setDialog("open");
          }}><PlayCircle className="h-4 w-4" aria-hidden /> Open shift</button>
        )
      }
    >
      {notice ? <p role="status" className="mb-3 text-sm text-emerald-700">{notice}</p> : null}
      {updating ? <p role="status" className="mb-3 text-sm font-medium text-slate-600">Updating the figures…</p> : null}
      {!shift ? (
        <HmsEmptyState
          bare
          icon={PlayCircle}
          meaning="money"
          title={deskDrawerHolder ? "The desk drawer is in use" : "Your shift is closed"}
          description={
            deskDrawerHolder
              ? `The hotel shares one drawer at the desk. To take it over, ${deskDrawerHolder} counts it and ends their shift, then you open yours with the float they leave.`
              : handover
                ? `${handover.closedByName} closed with ${fmt(handover.amount, currency)} in the drawer. That float is ready to take over.`
                : sharedDeskDrawer
                  ? "The hotel shares one drawer at the desk. Open it with the opening float to start taking payments."
                  : "Open a shift with your opening float to start taking payments."
          }
        />
      ) : (
        <div aria-busy={updating} className={`space-y-4 ${updating ? "opacity-50" : ""}`}>
          <dl className={`grid gap-3 ${compact ? "grid-cols-2" : "grid-cols-2 lg:grid-cols-4"}`}>
            <Fig label="Opening float" value={fmt(f!.opening, currency)} />
            <Fig label="Cash from guests" value={fmt(f!.fromGuests, currency)} hint={shift.changeGiven > 0 ? `after ${fmt(shift.changeGiven, currency)} change given` : undefined} />
            <Fig label="Paid in / out / drops" value={`${fmt(f!.paidIn, currency)} / ${fmt(f!.paidOut, currency)} / ${fmt(f!.drops, currency)}`} />
            <Fig label="Expected cash now" value={fmt(f!.expected, currency)} strong />
            <Fig label="Card machine" value={fmt(shift.card.total, currency)} />
            <Fig label="Bank transfer" value={fmt(shift.transfer.total, currency)} />
            <Fig label="Receipts" value={String(shift.receipts)} hint={shift.voidedReceipts ? `${shift.voidedReceipts} cancelled` : undefined} />
          </dl>
          {settings.dropRequired && settings.dropLimit && f!.expected > settings.dropLimit ? (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">There is more than {fmt(settings.dropLimit, currency)} in the drawer. Drop some to the safe.</p>
          ) : null}
          {!compact && shift.events.length > 0 ? (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
              {shift.events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="flex items-center gap-2">{e.kind === "paid_in" ? <ArrowDownToLine className="h-4 w-4 text-emerald-700" aria-hidden /> : <ArrowUpFromLine className="h-4 w-4 text-amber-700" aria-hidden />}{KIND_LABEL[e.kind]}: {e.reason}</span>
                  <span className="tabular-nums text-slate-700">{fmt(e.amount, currency)} · {dateTime(e.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      <Dialog open={dialog === "open"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Open your shift</DialogTitle>
            <DialogDescription>Count the opening float in the drawer and confirm it.</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          {handover ? (
            <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
              <input type="checkbox" className="mt-1" checked={fromHandover} onChange={(e) => { setFromHandover(e.target.checked); if (e.target.checked) setFloat(String(handover.amount)); }} />
              <span>Take over the float {handover.closedByName} left: <strong>{fmt(handover.amount, currency)}</strong> (closed {dateTime(handover.closedAt)}).</span>
            </label>
          ) : null}
          <div>
            <label htmlFor="open-float" className="mb-1 block text-sm font-medium text-slate-800">Opening float</label>
            <input id="open-float" inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value.replace(/[^\d.]/g, ""))} className={hmsInput} />
          </div>
          <button type="button" className={hmsButton.primary} disabled={busy || float === ""} onClick={openShift}>{busy ? "Opening…" : "Open shift"}</button>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "event"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Paid in, paid out or cash drop</DialogTitle>
            <DialogDescription>Money that moves in or out of the drawer without a guest&apos;s bill, such as petty cash or a drop to the safe.</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="What happened">
            {(["paid_out", "paid_in", "drop"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`rounded-xl border px-2 py-2 text-sm font-medium ${kind === k ? "border-sky-600 bg-sky-50 text-sky-900" : "border-slate-300 bg-white text-slate-800"}`}>{KIND_LABEL[k]}</button>
            ))}
          </div>
          <div>
            <label htmlFor="ev-amount" className="mb-1 block text-sm font-medium text-slate-800">Amount</label>
            <input id="ev-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} className={hmsInput} />
          </div>
          <div>
            <label htmlFor="ev-reason" className="mb-1 block text-sm font-medium text-slate-800">{kind === "paid_in" ? "Where it came from" : kind === "paid_out" ? "What it was paid out for" : "Where it went"}</label>
            <input id="ev-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={hmsInput} maxLength={200} />
          </div>
          <button type="button" className={hmsButton.primary} disabled={busy || !Number(amount) || !reason.trim()} onClick={recordEvent}>{busy ? "Recording…" : "Record"}</button>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "close"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Close your shift</DialogTitle>
            <DialogDescription>Count the cash in the drawer by note and coin. Once closed, the shift is locked.</DialogDescription>
          </DialogHeader>
          <HmsAlert message={error} />
          {shift ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {settings.denominations.map((d) => (
                  <label key={d} className="flex items-center gap-2 rounded-xl border border-slate-200 px-2 py-1.5 text-sm">
                    <span className="w-16 shrink-0 font-semibold tabular-nums text-slate-900">{d.toLocaleString("en-NG")}</span>
                    <span aria-hidden className="text-slate-500">×</span>
                    <input aria-label={`How many ${d}`} inputMode="numeric" value={counts[String(d)] ?? ""} onChange={(e) => setCounts({ ...counts, [String(d)]: e.target.value.replace(/\D/g, "").slice(0, 6) })} className="w-full min-w-0 rounded-lg border border-slate-300 px-2 py-1 text-right tabular-nums" placeholder="0" />
                  </label>
                ))}
              </div>
              <div>
                <label htmlFor="close-loose" className="mb-1 block text-sm font-medium text-slate-800">Other cash (loose change not listed above)</label>
                <input id="close-loose" inputMode="decimal" value={loose} onChange={(e) => setLoose(e.target.value.replace(/[^\d.]/g, ""))} className={hmsInput} />
              </div>
              <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-3">
                <div><p className="text-slate-600">Expected</p><p className="font-bold tabular-nums text-slate-900">{fmt(shift.cash.expected, currency)}</p></div>
                <div><p className="text-slate-600">Counted</p><p className="font-bold tabular-nums text-slate-900">{fmt(counted, currency)}</p></div>
                <div><p className="text-slate-600">Variance</p><p className={`font-bold tabular-nums ${check && check.variance !== 0 ? (check.withinTolerance ? "text-amber-700" : "text-red-700") : "text-emerald-700"}`}>{fmt(check?.variance ?? 0, currency)}</p></div>
              </div>
              {check?.needsReason ? (
                <div>
                  <label htmlFor="close-reason" className="mb-1 block text-sm font-medium text-slate-800">Why is the count off? (needed: it is beyond the {fmt(settings.varianceTolerance, currency)} the hotel allows)</label>
                  <input id="close-reason" value={varianceReason} onChange={(e) => setVarianceReason(e.target.value)} className={hmsInput} maxLength={300} />
                  <p className="mt-1 text-xs text-slate-600">A manager will be asked to review this shift.</p>
                </div>
              ) : null}
              <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium text-slate-800">Card machine and bank transfers</legend>
                <p className="text-xs text-slate-600">Check the totals against the machine&apos;s end-of-day slip and your bank alerts, then tick them off.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="text-sm text-slate-700">Card machine: system says <strong>{fmt(shift.card.total, currency)}</strong></p>
                    <input aria-label="Total on the machine slip" inputMode="decimal" value={cardReported} onChange={(e) => setCardReported(e.target.value.replace(/[^\d.]/g, ""))} className={`${hmsInput} mt-1`} placeholder="Total on the machine slip" />
                    <label className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" checked={tickCard} onChange={(e) => setTickCard(e.target.checked)} /> Checked against the slip</label>
                  </div>
                  <div>
                    <p className="text-sm text-slate-700">Bank transfers: system says <strong>{fmt(shift.transfer.total, currency)}</strong></p>
                    <input aria-label="Total of bank alerts" inputMode="decimal" value={transferReported} onChange={(e) => setTransferReported(e.target.value.replace(/[^\d.]/g, ""))} className={`${hmsInput} mt-1`} placeholder="Total of the bank alerts" />
                    <label className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" checked={tickTransfer} onChange={(e) => setTickTransfer(e.target.checked)} /> Checked against bank alerts</label>
                  </div>
                </div>
              </fieldset>
              <div>
                <label htmlFor="close-notes" className="mb-1 block text-sm font-medium text-slate-800">Handover note <span className="font-normal text-slate-500">(optional; the next person on shift sees it)</span></label>
                <input id="close-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className={hmsInput} maxLength={500} />
              </div>
              {settings.closeNeedsSecondApprover ? <PinField id="close-pin" value={pin} onChange={setPin} label="Second approver's PIN (the hotel asks for a second person to close)" /> : null}
              <button type="button" className={hmsButton.primary} disabled={busy || (Boolean(check?.needsReason) && !varianceReason.trim())} onClick={closeShift}>{busy ? "Closing…" : "Close shift"}</button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </HmsCard>
  );
}

function Fig({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-white"}`}>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-600">{label}</dt>
      <dd className={`mt-0.5 break-words tabular-nums ${strong ? "text-lg font-bold text-emerald-900" : "text-base font-semibold text-slate-900"}`}>{value}</dd>
      {hint ? <p className="text-xs text-slate-600">{hint}</p> : null}
    </div>
  );
}

export { HmsPill };
