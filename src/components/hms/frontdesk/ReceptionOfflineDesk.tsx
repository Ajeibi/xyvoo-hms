"use client";

import { missingMessage } from "@/lib/hms/checkin-rules-shared";
import { CHECKIN_PAY_METHODS, CHECKIN_PAY_METHOD_LABEL, type CheckInPayMethod } from "@/lib/hms/checkin-payment-shared";
import { useEffect, useMemo, useState } from "react";
import { CloudOff, X } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet, SavedCopyBanner } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { useReceptionAction, type ReceptionRunResult } from "@/components/hms/frontdesk/useReceptionAction";
import { useReceiptSeries } from "@/components/hms/pwa/offline/useReceiptSeries";
import { printOfflineReceipt, type OfflineTaken } from "@/components/hms/frontdesk/offline-receipt";
import { getDeviceId } from "@/lib/hms/pwa/device-info";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import {
  ONLINE_ONLY_ACTIONS,
  RC_REQUEST_DEPARTMENTS,
  RC_SNAPSHOT,
  assignRoomAction,
  checkInAction,
  checkOutAction,
  formatOwed,
  freeRoomsAsOf,
  pendingStayChange,
  guestNoteAction,
  paymentAction,
  pendingPaymentTotal,
  requestAction,
  roomMatches,
  roomNoteAction,
  stayMatches,
  waitingReceptionItems,
  type ReceptionRoom,
  type ReceptionSnapshot,
  type ReceptionStay,
} from "@/lib/hms/pwa/offline/reception-actions";

type Tab = "arrivals" | "departures" | "inHouse" | "rooms";
const TABS: { id: Tab; label: string }[] = [
  { id: "arrivals", label: "Arrivals" },
  { id: "departures", label: "Departures" },
  { id: "inHouse", label: "In house" },
  { id: "rooms", label: "Rooms" },
];

const field =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";
const btn =
  "inline-flex min-h-9 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";
const btnPrimary =
  "inline-flex min-h-9 items-center justify-center rounded-lg bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

/** Disabled on purpose. The reason is on the button (hover or long-press) and written out beside it. */
function OnlineOnlyButton({ label, reason }: { label: string; reason: string }) {
  return (
    <button type="button" disabled title={reason} aria-label={`${label}. ${reason}`} className="min-h-9 cursor-not-allowed rounded-lg border border-dashed border-slate-300 bg-slate-100 px-3 py-1.5 text-sm font-medium text-slate-500">
      {label}
    </button>
  );
}

function resultText(r: ReceptionRunResult) {
  if (r.kind === "queued") return "Saved on this device. It is sent when the connection is back.";
  if (r.kind === "sent") return r.message ?? "Sent.";
  return r.message;
}

/**
 * Check-in, check-out or a room for a stay, with no connection (OF-7). Rooms offered are the ones free in the saved
 * copy, of the guest's type, minus any this device has given out since. Another desk may still have taken one: the
 * server settles that when it syncs (the booking is kept without a room, and free rooms are suggested).
 */
function StayActionForm({
  slug,
  mode,
  stay,
  snapshot,
  owed,
  currency,
  onDone,
}: {
  slug: string;
  mode: "check-in" | "check-out" | "room";
  stay: ReceptionStay;
  snapshot: ReceptionSnapshot;
  owed: number | null;
  currency: string;
  onDone: () => void;
}) {
  const run = useReceptionAction(slug);
  const { items } = useOffline().state;
  const savedAt = new Date(snapshot.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const rooms = useMemo(() => freeRoomsAsOf(snapshot, stay, items).filter((r) => r.code !== stay.roomCode), [snapshot, stay, items]);
  const [roomId, setRoomId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Payment before check-in (CP-5), as of the saved copy. Recorded only: the desk takes the money itself.
  const due = mode === "check-in" ? stay.checkInDue : undefined;
  const short = due?.short ?? 0;
  const [payAmount, setPayAmount] = useState(short > 0 ? short.toFixed(2) : "");
  const [payMethod, setPayMethod] = useState<CheckInPayMethod>("cash");
  const [payRef, setPayRef] = useState("");
  const [letInShort, setLetInShort] = useState(false);
  const [approvalPin, setApprovalPin] = useState("");
  const [reason, setReason] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const room = snapshot.rooms.find((r) => r.id === roomId) ?? null;
    if (mode === "room" && !room) return setMsg({ ok: false, text: "Pick a room." });
    if (mode === "check-in" && !room && !stay.roomCode) return setMsg({ ok: false, text: "Pick a room for the guest." });
    let payment: Parameters<typeof checkInAction>[3] & { approvalPin?: string } = {};
    if (short > 0) {
      const amount = Math.round((Number(payAmount) || 0) * 100) / 100;
      if (amount < 0) return setMsg({ ok: false, text: "Enter the amount taken." });
      if (amount + 0.005 < short && !letInShort)
        return setMsg({ ok: false, text: `${formatPricingAmount(short, currency)} is due before check-in. Take it, or tick "Check in without the full amount".` });
      if (amount + 0.005 < short && due?.reasonRequired && !reason.trim()) return setMsg({ ok: false, text: "Say why the guest goes in without the full amount." });
      payment = {
        ...(amount > 0 ? { checkInPayment: { amount, method: payMethod, ...(payRef.trim() ? { reference: payRef.trim() } : {}) } } : {}),
        ...(amount + 0.005 < short && reason.trim() ? { overrideReason: reason.trim() } : {}),
      };
    }
    setBusy(true);
    const built = mode === "check-out" ? checkOutAction(stay, owed) : mode === "room" ? assignRoomAction(stay, room!) : checkInAction(stay, room, undefined, payment);
    // The approver's PIN is checked on this device when offline and never kept in the outbox (OF-8).
    if (mode === "check-in" && letInShort && approvalPin.trim()) built.payload = { ...built.payload, approvalPin: approvalPin.trim() };
    const result = await run(built);
    setBusy(false);
    const ok = result.kind === "queued" || result.kind === "sent";
    setMsg({ ok, text: resultText(result) });
    // A clash the server settled stays on screen until it is read.
    if (ok && !(result.kind === "sent" && result.message)) window.setTimeout(onDone, 1600);
  }

  const heading = mode === "check-out" ? `Check out ${stay.guestName}` : mode === "room" ? `${stay.roomCode ? "Move" : "Give a room to"} ${stay.guestName}` : `Check in ${stay.guestName}`;
  return (
    <form onSubmit={submit} className="mt-2 space-y-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
      <p className="text-sm font-semibold text-slate-900">{heading}</p>
      {mode === "check-out" ? (
        <p className="text-xs text-slate-700">
          {owed != null && owed > 0 ? `About ${formatPricingAmount(owed, currency)} still owed as of the saved copy. Take payment first if the guest is paying now. ` : "Nothing owed as of the saved copy. "}
          The check-out stands when it syncs. Anything still owed then goes to Needs attention with the guest&apos;s contact.
        </p>
      ) : (
        <>
          <label className="block text-xs font-medium text-slate-700">
            Room (free as of {savedAt}
            {stay.roomType ? `, ${stay.roomType}` : ""})
            <select className={field} value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">{mode === "check-in" && stay.roomCode ? `Keep room ${stay.roomCode}` : "Choose a room"}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} · {r.status} · floor {r.floor}
                </option>
              ))}
            </select>
          </label>
          {rooms.length === 0 ? <p className="text-[11px] text-amber-900">No other room of this type looked free in the saved copy.</p> : null}
          {mode === "check-in" && due && due.required > 0 ? (
            <fieldset className="space-y-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-2 text-[11px] text-amber-950">
              <legend className="px-1 text-xs font-semibold">
                Due before check-in: {formatPricingAmount(due.required, currency)} (paid {formatPricingAmount(due.paid, currency)} as of {savedAt})
              </legend>
              {short > 0 ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block font-medium">
                      Amount taken now
                      <input className={field} inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                    </label>
                    <label className="block font-medium">
                      How
                      <select className={field} value={payMethod} onChange={(e) => setPayMethod(e.target.value as CheckInPayMethod)}>
                        {CHECKIN_PAY_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {CHECKIN_PAY_METHOD_LABEL[m]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="block font-medium">
                    Slip or transfer reference (optional)
                    <input className={field} value={payRef} onChange={(e) => setPayRef(e.target.value)} />
                  </label>
                  <p>This only records the payment. Take the money at the desk as usual.</p>
                  <label className="flex items-center gap-2 font-medium">
                    <input type="checkbox" checked={letInShort} onChange={(e) => setLetInShort(e.target.checked)} />
                    Check in without the full amount
                  </label>
                  {letInShort ? (
                    <>
                      <label className="block font-medium">
                        Approver&apos;s PIN
                        <input className={field} type="password" autoComplete="off" value={approvalPin} onChange={(e) => setApprovalPin(e.target.value)} />
                      </label>
                      <label className="block font-medium">
                        Why{due.reasonRequired ? " (required)" : ""}
                        <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
                      </label>
                      <p>Without a PIN the check-in still goes through offline, and shows in Needs attention once it syncs.</p>
                    </>
                  ) : null}
                </>
              ) : (
                <p>Paid in full as of the saved copy.</p>
              )}
            </fieldset>
          ) : null}
          {mode === "check-in" && stay.missingDetails?.length ? (
            <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
              {missingMessage(stay.missingDetails)} The check-in still goes through offline. Take the details from the guest; once it syncs it shows in
              Needs attention so they can be added on the guest&apos;s profile.
            </p>
          ) : null}
          <p className="text-[11px] text-slate-600">Another desk may have given this room out since {savedAt}. If so, the booking is kept without a room when it syncs, and free rooms are suggested.</p>
        </>
      )}
      <div className="flex items-center gap-2">
        <button type="submit" className={btnPrimary} disabled={busy || Boolean(msg?.ok)}>
          {busy ? "Saving…" : mode === "check-out" ? "Check out" : mode === "room" ? "Save room" : "Check in"}
        </button>
        <button type="button" className={btn} onClick={onDone}>
          {msg?.ok ? "Close" : "Cancel"}
        </button>
      </div>
      {msg ? (
        <p role="status" className={`text-xs font-medium ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </form>
  );
}

/** One request or note form, opened under a stay or a room. */
function EntryForm({
  slug,
  mode,
  stay,
  room,
  onDone,
}: {
  slug: string;
  mode: "request" | "housekeeping" | "note";
  stay?: ReceptionStay;
  room?: ReceptionRoom;
  onDone: () => void;
}) {
  const run = useReceptionAction(slug);
  const [text, setText] = useState("");
  const [details, setDetails] = useState("");
  const [department, setDepartment] = useState(mode === "housekeeping" ? "housekeeping" : "front_desk");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value) {
      setMsg({ ok: false, text: mode === "note" ? "Write the note first." : "Say what was asked for." });
      return;
    }
    setBusy(true);
    let result: ReceptionRunResult;
    if (mode === "note" && room) result = await run(roomNoteAction(room.id, room.code, value));
    else if (mode === "note" && stay?.guestId) result = await run(guestNoteAction(stay.guestId, stay.guestName, value));
    else if (stay) result = await run(requestAction(stay, { department, requestType: value, details }));
    else result = { kind: "refused", message: "Nothing to attach this to." };
    setBusy(false);
    const ok = result.kind === "queued" || result.kind === "sent";
    setMsg({ ok, text: resultText(result) });
    if (ok) {
      setText("");
      setDetails("");
      window.setTimeout(onDone, 1400);
    }
  }

  const heading = mode === "note" ? (room ? `Note on room ${room.code}` : `Note on ${stay?.guestName}`) : mode === "housekeeping" ? "Housekeeping request" : "Guest request";
  return (
    <form onSubmit={submit} className="mt-2 space-y-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
      <p className="text-sm font-semibold text-slate-900">{heading}</p>
      {mode === "request" ? (
        <label className="block text-xs font-medium text-slate-700">
          Send to
          <select className={field} value={department} onChange={(e) => setDepartment(e.target.value)}>
            {RC_REQUEST_DEPARTMENTS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="block text-xs font-medium text-slate-700">
        {mode === "note" ? "Note" : "What was asked for"}
        <input className={field} value={text} maxLength={mode === "note" ? 2000 : 120} onChange={(e) => setText(e.target.value)} placeholder={mode === "note" ? "e.g. Prefers a quiet room" : "e.g. Extra towels"} />
      </label>
      {mode !== "note" ? (
        <label className="block text-xs font-medium text-slate-700">
          Details (optional)
          <input className={field} value={details} maxLength={500} onChange={(e) => setDetails(e.target.value)} />
        </label>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" className={btn} onClick={onDone}>
          Cancel
        </button>
      </div>
      {msg ? (
        <p role="status" className={`text-xs font-medium ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </form>
  );
}

type Series = ReturnType<typeof useReceiptSeries>;
type Taken = OfflineTaken;

/**
 * Takes a payment with no connection (OF-6). Cash or card machine only. The receipt number comes from this
 * device's own series, so it never clashes with another device, and it is printed now and kept when it syncs.
 */
function PaymentForm({ slug, stay, currency, owed, series, onDone }: { slug: string; stay: ReceptionStay; currency: string; owed: number | null; series: Series; onDone: () => void }) {
  const run = useReceptionAction(slug);
  const [amount, setAmount] = useState(owed && owed > 0 ? owed.toFixed(2) : "");
  const [method, setMethod] = useState<"cash" | "pos">("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setError("Enter the amount received.");
      return;
    }
    setBusy(true);
    setError(null);
    // The number is used up now, even if saving fails: a number is never handed out twice.
    const receiptNo = series.take();
    const result = await run(paymentAction(stay, { amount: value, method, reference, deviceReceiptNo: receiptNo, deviceId: getDeviceId() }));
    setBusy(false);
    if (result.kind === "queued" || result.kind === "sent") {
      const t: Taken = { receiptNo, amount: value, method, reference: reference.trim(), at: new Date().toISOString() };
      setTaken(t);
      printOfflineReceipt(stay, currency, t);
      return;
    }
    setError(resultText(result));
  }

  if (taken) {
    return (
      <div role="status" className="mt-2 space-y-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950">
        <p className="font-semibold">
          {formatPricingAmount(taken.amount, currency)} taken{taken.receiptNo ? `, receipt ${taken.receiptNo}` : ""}.
        </p>
        <p className="text-xs">Saved on this device. It is added to the bill when the connection is back.</p>
        {!taken.receiptNo ? <p className="text-xs font-medium text-amber-900">This device has no receipt numbers in hand, so no receipt was printed. One is issued when it syncs.</p> : null}
        <div className="flex gap-2">
          {taken.receiptNo ? (
            <button type="button" className={btn} onClick={() => printOfflineReceipt(stay, currency, taken)}>
              Print again
            </button>
          ) : null}
          <button type="button" className={btnPrimary} onClick={onDone}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-2 space-y-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
      <p className="text-sm font-semibold text-slate-900">Take payment, {stay.guestName}</p>
      <label className="block text-xs font-medium text-slate-700">
        Amount received ({currency})
        <input className={field} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <fieldset className="flex gap-3 text-xs font-medium text-slate-700">
        <legend className="sr-only">How it was paid</legend>
        <label className="inline-flex items-center gap-1.5">
          <input type="radio" name="method" checked={method === "cash"} onChange={() => setMethod("cash")} /> Cash
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="radio" name="method" checked={method === "pos"} onChange={() => setMethod("pos")} /> Card machine (POS)
        </label>
      </fieldset>
      <label className="block text-xs font-medium text-slate-700">
        Reference (optional)
        <input className={field} value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} placeholder={method === "pos" ? "Card machine slip number" : ""} />
      </label>
      <p className="text-[11px] text-slate-600">
        {series.left > 0 ? `Receipt numbers left on this device: ${series.left}.` : "No receipt numbers on this device: the receipt is issued when it syncs."} Only record money you have in hand.
      </p>
      <div className="flex items-center gap-2">
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busy ? "Saving…" : `Record ${amount && Number(amount) > 0 ? formatPricingAmount(Number(amount), currency) : "payment"}`}
        </button>
        <button type="button" className={btn} onClick={onDone}>
          Cancel
        </button>
      </div>
      {error ? <p className="text-xs font-medium text-red-700">{error}</p> : null}
    </form>
  );
}

function StayRow({ slug, stay, snapshot, savedAt, series }: { slug: string; stay: ReceptionStay; snapshot: ReceptionSnapshot; savedAt: number; series: Series }) {
  const currency = snapshot.currency;
  const [open, setOpen] = useState<null | "request" | "housekeeping" | "note" | "payment" | "check-in" | "check-out" | "room">(null);
  const { items } = useOffline().state;
  const waiting = waitingReceptionItems(items).filter((i) => i.recordKey === `rc-stay:${stay.reservationId}` || (stay.guestId && i.recordKey === `rc-guest:${stay.guestId}`)).length;
  const pendingPaid = pendingPaymentTotal(items, stay.reservationId);
  const owedNow = stay.balanceOwed == null ? null : Math.round((stay.balanceOwed - pendingPaid) * 100) / 100;
  // What this device did and has not sent yet shows at once, marked "Not synced yet".
  const local = pendingStayChange(items, stay.reservationId);
  const localRoom = local.roomId ? (snapshot.rooms.find((r) => r.id === local.roomId)?.code ?? null) : null;
  const shown: ReceptionStay = { ...stay, roomCode: localRoom ?? stay.roomCode, status: local.checkedIn ? "checked_in" : stay.status };
  const inHouse = shown.status === "checked_in" && !local.checkedOut;
  const canPay = inHouse;
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold text-slate-900">{stay.guestName}</span>
        {stay.isVip ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">VIP</span> : null}
        {waiting ? <NotSentYet /> : null}
      </div>
      <p className="mt-0.5 text-xs text-slate-600">
        {local.checkedOut ? <span className="font-semibold text-amber-900">Checked out on this device · </span> : local.checkedIn ? <span className="font-semibold text-amber-900">Checked in on this device · </span> : null}
        {shown.roomCode ? `Room ${shown.roomCode}` : "No room yet"}
        {stay.roomType ? ` · ${stay.roomType}` : ""} · {shortDate(stay.arrivalAt)} to {shortDate(stay.departureAt)} · {stay.confirmationCode}
      </p>
      <p className="mt-0.5 text-xs text-slate-600">
        {stay.phone ? <>Phone {stay.phone} · </> : null}
        <span className="font-medium text-slate-800">{formatOwed(stay, currency)}</span> as of {new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (saved copy, may have changed)
      </p>
      {pendingPaid > 0 ? (
        <p className="mt-0.5 text-xs font-medium text-amber-900">
          {formatPricingAmount(pendingPaid, currency)} taken on this device, not sent yet{owedNow != null ? `. About ${formatPricingAmount(Math.max(0, owedNow), currency)} left to pay` : ""}.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {canPay ? (
          <button type="button" className={btn} onClick={() => setOpen(open === "payment" ? null : "payment")}>
            Take payment
          </button>
        ) : null}
        <button type="button" className={btn} onClick={() => setOpen(open === "request" ? null : "request")}>
          Log request
        </button>
        <button type="button" className={btn} onClick={() => setOpen(open === "housekeeping" ? null : "housekeeping")}>
          Housekeeping request
        </button>
        {stay.guestId ? (
          <button type="button" className={btn} onClick={() => setOpen(open === "note" ? null : "note")}>
            Add note
          </button>
        ) : null}
        {stay.status === "confirmed" && !local.checkedIn ? (
          <>
            <button type="button" className={btn} onClick={() => setOpen(open === "check-in" ? null : "check-in")}>
              Check in
            </button>
            <button type="button" className={btn} onClick={() => setOpen(open === "room" ? null : "room")}>
              {shown.roomCode ? "Change room" : "Give a room"}
            </button>
          </>
        ) : null}
        {inHouse ? (
          <>
            <button type="button" className={btn} onClick={() => setOpen(open === "room" ? null : "room")}>
              Move room
            </button>
            <button type="button" className={btn} onClick={() => setOpen(open === "check-out" ? null : "check-out")}>
              Check out
            </button>
          </>
        ) : null}
      </div>
      {open === "payment" ? (
        <PaymentForm slug={slug} stay={shown} currency={currency} owed={owedNow} series={series} onDone={() => setOpen(null)} />
      ) : open === "check-in" || open === "check-out" || open === "room" ? (
        <StayActionForm key={open} slug={slug} mode={open} stay={shown} snapshot={snapshot} owed={owedNow} currency={currency} onDone={() => setOpen(null)} />
      ) : open ? (
        <EntryForm key={open} slug={slug} mode={open} stay={shown} onDone={() => setOpen(null)} />
      ) : null}
    </li>
  );
}

function RoomRow({ slug, room }: { slug: string; room: ReceptionRoom }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-slate-900">Room {room.code}</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{room.status}</span>
      </div>
      <p className="mt-0.5 text-xs text-slate-600">
        {room.typeName} · Floor {room.floor}
        {room.occupant ? ` · ${room.occupant}` : ""}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setOpen(!open)}>
          Add room note
        </button>
      </div>
      <p className="mt-1 text-[11px] text-slate-500">To put a guest in this room, open the guest under Arrivals or In house.</p>
      {open ? <EntryForm slug={slug} mode="note" room={room} onDone={() => setOpen(false)} /> : null}
    </li>
  );
}

/**
 * The offline desk (plan section 7). Shown only while there is no connection. Reads the saved copy and lets the
 * front desk look guests and rooms up, log requests and notes, (OF-6) take cash or card-machine payments under
 * this device's own receipt numbers, and (OF-7) check guests in and out and give or move rooms. Refunds stay off.
 */
export function ReceptionOfflineDesk({ slug }: { slug: string }) {
  const { manager, state } = useOffline();
  const offline = state.ready && !state.online;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("inHouse");
  const [query, setQuery] = useState("");
  const [snap, setSnap] = useState<{ data: ReceptionSnapshot; fetchedAt: number } | null | undefined>(undefined);
  // Runs online too: that is when the device is handed receipt numbers for later.
  const series = useReceiptSeries(slug, state.ready && state.online);

  useEffect(() => {
    if (!offline || !manager) return;
    let alive = true;
    void manager.getSnapshot(RC_SNAPSHOT).then((row) => {
      if (!alive) return;
      setSnap(row ? { data: row.data as ReceptionSnapshot, fetchedAt: row.fetchedAt } : null);
    });
    return () => {
      alive = false;
    };
  }, [offline, manager]);

  const rows = useMemo(() => {
    if (!snap) return [];
    if (tab === "rooms") return snap.data.rooms.filter((r) => roomMatches(r, query));
    return snap.data[tab].filter((s) => stayMatches(s, query));
  }, [snap, tab, query]);

  const waiting = waitingReceptionItems(state.items);
  if (!offline) return null;

  return (
    <>
      <div role="status" className="fixed inset-x-0 top-0 z-[60] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-100 px-4 py-2 text-center text-xs font-semibold text-amber-950 shadow">
        <CloudOff className="h-4 w-4" aria-hidden />
        <span>No connection. Check-in, check-out, rooms and payments work on the offline desk and sync when the connection is back. Refunds are switched off.</span>
        <button type="button" data-offline-exempt className="rounded-md bg-amber-900 px-2.5 py-1 text-white hover:bg-amber-950" onClick={() => setOpen(true)}>
          Open the offline desk{waiting.length ? ` (${waiting.length} not sent)` : ""}
        </button>
      </div>
      {open ? (
        <aside data-offline-exempt aria-label="Offline desk" className="fixed bottom-0 right-0 top-10 z-[70] flex w-full max-w-md flex-col border-l border-slate-300 bg-slate-50 shadow-2xl">
          <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Offline desk</h2>
              <p className="text-xs text-slate-600">Look guests up, check them in and out, give rooms, take payments and log requests. All of it is sent when the connection is back.</p>
            </div>
            <button type="button" className={btn} aria-label="Close the offline desk" onClick={() => setOpen(false)}>
              <X className="h-4 w-4" aria-hidden />
            </button>
          </header>
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {snap === undefined ? <p className="text-sm text-slate-600">Opening the saved copy…</p> : null}
            {snap === null ? (
              <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">
                Nothing is saved on this device yet. Open the front desk while online and a copy is kept here for next time.
              </p>
            ) : null}
            {snap ? (
              <>
                <SavedCopyBanner fetchedAt={snap.fetchedAt} />
                <input className={field} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, room, phone or booking code" aria-label="Search the saved copy" />
                <div role="tablist" className="flex flex-wrap gap-1.5">
                  {TABS.map((t) => (
                    <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`rounded-full px-3 py-1 text-xs font-semibold ${tab === t.id ? "bg-blue-700 text-white" : "bg-white text-slate-700 ring-1 ring-slate-300"}`}>
                      {t.label} ({snap.data[t.id].length})
                    </button>
                  ))}
                </div>
                {rows.length === 0 ? <p className="text-sm text-slate-600">Nothing matches in this saved copy.</p> : null}
                <ul className="space-y-2">
                  {tab === "rooms"
                    ? (rows as ReceptionRoom[]).map((r) => <RoomRow key={r.id} slug={slug} room={r} />)
                    : (rows as ReceptionStay[]).map((s) => <StayRow key={s.reservationId} slug={slug} stay={s} snapshot={snap.data} savedAt={snap.fetchedAt} series={series} />)}
                </ul>
              </>
            ) : null}

            <section className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="text-sm font-semibold text-slate-900">Only with a connection</h3>
              <ul className="mt-2 space-y-1.5">
                {ONLINE_ONLY_ACTIONS.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-start gap-2 text-xs text-slate-600">
                    <OnlineOnlyButton label={a.label} reason={a.reason} />
                    <span className="flex-1 pt-1.5">{a.reason}</span>
                  </li>
                ))}
              </ul>
            </section>

            {waiting.length ? (
              <section className="rounded-xl border border-slate-200 bg-white p-3">
                <h3 className="text-sm font-semibold text-slate-900">Not sent yet ({waiting.length})</h3>
                <ul className="mt-2 space-y-1 text-xs text-slate-700">
                  {waiting.map((i) => (
                    <li key={i.clientRef}>
                      {i.label}
                      {i.state === "needs-review" ? " (needs review)" : i.state === "failed" ? " (could not be sent)" : ""}
                      {i.message && (i.state === "needs-review" || i.state === "failed") ? <span className="block text-slate-500">{i.message}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        </aside>
      ) : null}
    </>
  );
}
