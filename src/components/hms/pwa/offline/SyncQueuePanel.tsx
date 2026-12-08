"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet } from "@/components/hms/pwa/offline/SavedCopyBanner";
import type { OutboxItem } from "@/lib/hms/pwa/offline/outbox-core";

const btn =
  "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function stateLabel(item: OutboxItem) {
  switch (item.state) {
    case "pending":
      return "Waiting to send";
    case "sending":
      return "Sending";
    case "synced":
      return "Sent";
    case "needs-review":
      return "Needs review";
    default:
      return "Could not be sent";
  }
}

/** Test tool: a harmless shift note that goes through the whole offline path. */
function TestNote() {
  const { manager } = useOffline();
  const [text, setText] = useState("");
  const [conflict, setConflict] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || !manager) return;
    setError("");
    try {
      await manager.enqueue({
        kind: "shift-note",
        endpoint: "/api/hms/app/demo-note",
        payload: { body, demoConflict: conflict },
        label: `Note: ${body.slice(0, 60)}`,
        maxAgeHours: 24,
      });
      const lines = [`Note: ${body.slice(0, 60)}`, ...recent].slice(0, 5);
      setRecent(lines);
      // Keep a saved copy too, so the offline shell has something to show.
      await manager.saveSnapshot("demo-notes", { lines }, { title: "Test notes made on this device", lines });
      setText("");
      setConflict(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    }
  }

  return (
    <form onSubmit={save} data-offline-ignore className="space-y-2 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold text-slate-900">Offline test: add a note</h3>
      <p className="text-xs text-slate-600">Saves a low-priority shift note. Turn the network off, add one, reload, then reconnect.</p>
      <label className="block text-sm text-slate-700">
        Note
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          data-testid="offline-note-input"
        />
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={conflict} onChange={(e) => setConflict(e.target.checked)} />
        Pretend someone else already changed it (sends it to review)
      </label>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <button type="submit" className={btn} disabled={!text.trim()} data-testid="offline-note-save">
        Save note
      </button>
    </form>
  );
}

/** The Sync queue: what is waiting and what needs review, with retry and discard (own items only). */
export function SyncQueuePanel({ open, onClose, showTools }: { open: boolean; onClose: () => void; showTools: boolean }) {
  const { state, manager } = useOffline();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const items = state.items.filter((i) => i.state !== "synced");
  const synced = state.items.filter((i) => i.state === "synced");
  // Sent, but the hotel saved it with a note or someone changed the record first: kept in "Needs attention".
  const noted = synced.filter((i) => i.message);
  const inboxSlug = [...items, ...noted].find((i) => i.state === "needs-review" || i.message)?.slug ?? null;

  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="sync-queue-title" className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl" data-testid="sync-queue">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <h2 id="sync-queue-title" className="text-base font-semibold text-slate-900">
            Sync queue
          </h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="space-y-4 overflow-y-auto px-4 py-4">
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <span>{state.online ? "Online" : "Offline"}</span>
            <span aria-hidden>·</span>
            <span>{state.lastSyncAt ? `Last sync ${time(state.lastSyncAt)}` : "Not synced yet"}</span>
            <button type="button" className={`${btn} ml-auto`} onClick={() => void manager?.flushNow()} disabled={!state.online || state.syncing} data-testid="sync-now">
              <RefreshCw className={`h-4 w-4 ${state.syncing ? "animate-spin" : ""}`} aria-hidden /> Sync now
            </button>
          </div>
          {state.clockOff ? (
            <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              This device&apos;s clock is {Math.round(Math.abs(state.offsetMs ?? 0) / 60000)} minutes {state.offsetMs! > 0 ? "behind" : "ahead of"} the server. Saved actions are sent with the corrected time, but please fix the clock.
            </p>
          ) : null}
          {state.lastMessage ? <p className="text-sm text-slate-600">{state.lastMessage}</p> : null}

          {items.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing is waiting. Everything saved on this device has been sent.</p>
          ) : (
            <ul className="space-y-2" data-testid="sync-items">
              {items.map((item) => {
                const problem = item.state === "needs-review" || item.state === "failed";
                return (
                  <li key={item.clientRef} className={`rounded-xl border px-3 py-2 ${problem ? "border-red-200 bg-red-50" : "border-slate-200"}`}>
                    <p className="text-sm font-medium text-slate-900">
                      {item.label}
                      {!problem ? <NotSentYet /> : null}
                    </p>
                    <p className="text-xs text-slate-600">
                      {stateLabel(item)} · made {time(item.createdAt)}
                      {item.attempts > 0 ? ` · tried ${item.attempts} ${item.attempts === 1 ? "time" : "times"}` : ""}
                    </p>
                    {item.message ? <p className={`mt-1 text-sm ${problem ? "text-red-800" : "text-slate-600"}`}>{item.message}</p> : null}
                    <div className="mt-2 flex gap-2">
                      {problem ? (
                        <button type="button" className={btn} onClick={() => void manager?.retry(item.clientRef)}>
                          Try again
                        </button>
                      ) : null}
                      <button type="button" className={btn} onClick={() => void manager?.discard(item.clientRef)}>
                        Discard
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {noted.length ? (
            <ul className="space-y-2" data-testid="sync-noted">
              {noted.map((item) => (
                <li key={item.clientRef} className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                  <p className="text-sm font-medium text-slate-900">{item.label}</p>
                  <p className="text-xs text-slate-600">Sent {item.syncedAt ? time(item.syncedAt) : ""} · with a note</p>
                  <p className="mt-1 text-sm text-amber-900">{item.message}</p>
                </li>
              ))}
            </ul>
          ) : null}
          {inboxSlug ? (
            <a href={`/hms/${inboxSlug}/needs-attention`} className="inline-block text-sm font-medium text-blue-700 underline" data-testid="sync-needs-attention">
              Open Needs attention
            </a>
          ) : null}
          {synced.length ? <p className="text-xs text-slate-500">{synced.length} sent in the last hour.</p> : null}
          {showTools ? <TestNote /> : null}
        </div>
      </div>
    </div>
  );
}
