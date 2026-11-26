"use client";

import { useEffect, useMemo, useState } from "react";
import { CloudOff, X } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet, SavedCopyBanner } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { useReceptionAction, type ReceptionRunResult } from "@/components/hms/frontdesk/useReceptionAction";
import {
  ONLINE_ONLY_ACTIONS,
  RC_REQUEST_DEPARTMENTS,
  RC_SNAPSHOT,
  formatOwed,
  guestNoteAction,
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
  if (r.kind === "sent") return "Sent.";
  return r.message;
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

function StayRow({ slug, stay, currency, savedAt, tab }: { slug: string; stay: ReceptionStay; currency: string; savedAt: number; tab: Tab }) {
  const [open, setOpen] = useState<null | "request" | "housekeeping" | "note">(null);
  const { items } = useOffline().state;
  const waiting = waitingReceptionItems(items).filter((i) => i.recordKey === `rc-stay:${stay.reservationId}` || (stay.guestId && i.recordKey === `rc-guest:${stay.guestId}`)).length;
  const checkOut = tab !== "arrivals";
  const action = ONLINE_ONLY_ACTIONS.find((a) => a.id === (checkOut ? "check-out" : "check-in"))!;
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold text-slate-900">{stay.guestName}</span>
        {stay.isVip ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">VIP</span> : null}
        {waiting ? <NotSentYet /> : null}
      </div>
      <p className="mt-0.5 text-xs text-slate-600">
        {stay.roomCode ? `Room ${stay.roomCode}` : "No room yet"}
        {stay.roomType ? ` · ${stay.roomType}` : ""} · {shortDate(stay.arrivalAt)} to {shortDate(stay.departureAt)} · {stay.confirmationCode}
      </p>
      <p className="mt-0.5 text-xs text-slate-600">
        {stay.phone ? <>Phone {stay.phone} · </> : null}
        <span className="font-medium text-slate-800">{formatOwed(stay, currency)}</span> as of {new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (saved copy, may have changed)
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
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
        <OnlineOnlyButton label={action.label} reason={action.reason} />
      </div>
      <p className="mt-1 text-[11px] text-slate-500">{action.label}: {action.reason}</p>
      {open ? <EntryForm key={open} slug={slug} mode={open} stay={stay} onDone={() => setOpen(null)} /> : null}
    </li>
  );
}

function RoomRow({ slug, room }: { slug: string; room: ReceptionRoom }) {
  const [open, setOpen] = useState(false);
  const assign = ONLINE_ONLY_ACTIONS.find((a) => a.id === "assign-room")!;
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
        <OnlineOnlyButton label={assign.label} reason={assign.reason} />
      </div>
      <p className="mt-1 text-[11px] text-slate-500">{assign.reason}</p>
      {open ? <EntryForm slug={slug} mode="note" room={room} onDone={() => setOpen(false)} /> : null}
    </li>
  );
}

/**
 * The offline desk (plan section 7). Shown only while there is no connection. Reads the saved copy and lets the
 * front desk look guests and rooms up and log requests and notes. Everything that touches money, a room or a
 * reservation is shown switched off, with the reason. It never calls an endpoint other than the three queueable ones.
 */
export function ReceptionOfflineDesk({ slug }: { slug: string }) {
  const { manager, state } = useOffline();
  const offline = state.ready && !state.online;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("inHouse");
  const [query, setQuery] = useState("");
  const [snap, setSnap] = useState<{ data: ReceptionSnapshot; fetchedAt: number } | null | undefined>(undefined);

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
        <span>No connection. Check-in, check-out, room assignment, folio charges, payments, refunds and reservation changes are switched off.</span>
        <button type="button" data-offline-exempt className="rounded-md bg-amber-900 px-2.5 py-1 text-white hover:bg-amber-950" onClick={() => setOpen(true)}>
          Open the offline desk{waiting.length ? ` (${waiting.length} not sent)` : ""}
        </button>
      </div>
      {open ? (
        <aside data-offline-exempt aria-label="Offline desk" className="fixed bottom-0 right-0 top-10 z-[70] flex w-full max-w-md flex-col border-l border-slate-300 bg-slate-50 shadow-2xl">
          <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Offline desk</h2>
              <p className="text-xs text-slate-600">Look guests up and log requests. Nothing here changes a room or a bill.</p>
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
                    : (rows as ReceptionStay[]).map((s) => <StayRow key={s.reservationId} slug={slug} stay={s} currency={snap.data.currency} savedAt={snap.fetchedAt} tab={tab} />)}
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
