"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Clock, LogIn, LogOut, StickyNote } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HmsAlert, hmsButton } from "@/components/hms/hms-ui";

type Dept = { key: string; label: string; money: boolean; mode: "required" | "optional" | "off"; own: boolean; moneyPath: string | null; sharedDrawer: boolean };
type Shift = { id: string; department: string; startedAt: string; cashSessionId: string | null };
type Note = { shiftId: string; userName: string | null; department: string; endedAt: string; note: string };
type BoardNote = { id: string; body: string; priority: string; authorName: string; createdAt: string };
type MyShift = {
  person: { id: string; name: string };
  isAdmin: boolean;
  departments: Dept[];
  shift: Shift | null;
  drawerOpen: boolean;
  tillOpen?: boolean;
  tillPath?: string | null;
  shiftLabel?: string | null;
  notes: Note[];
  boardNotes?: BoardNote[];
  autoClosed: boolean;
};

/** Other screens (My shift, the Cashier's shift panel) tell the button to look again after opening or closing a drawer. */
export const SHIFT_CHANGED_EVENT = "hms-shift-changed";

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/**
 * "Start my shift / On shift" in the top bar, for every department that works in shifts (PWAs use the same bar).
 * A money department's shift starts on its My shift page (counting the float). When the PIN lock brings a new person
 * to the screen without a shift, it asks them to start one; it asks harder where their department requires it.
 */
export function ShiftButton({ slug }: { slug: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<MyShift | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [prompt, setPrompt] = useState(false);
  const [ending, setEnding] = useState(false);
  const [note, setNote] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/hotel/shifts/me?slug=${encodeURIComponent(slug)}`, { cache: "no-store" }).catch(() => null);
    if (!res?.ok) return null;
    const data = (await res.json()) as MyShift;
    setMe(data);
    return data;
  }, [slug]);

  useEffect(() => {
    let stop = false;
    void load().then((data) => {
      if (stop || !data) return;
      // A new face at this screen (signed in or switched in by PIN): ask once per person per browser session.
      const key = `hms-shift-seen-${slug}`;
      let seen: string | null = null;
      try {
        seen = window.sessionStorage.getItem(key);
        window.sessionStorage.setItem(key, data.person.id);
      } catch {
        /* private mode: no prompt memory, so no prompt */
        seen = data.person.id;
      }
      const own = data.departments.filter((d) => d.own);
      if (seen !== data.person.id && !data.shift && !data.isAdmin && own.length > 0) setPrompt(true);
      if (data.shift && data.notes.length > 0) setNotesOpen(true);
    });
    return () => {
      stop = true;
    };
  }, [load, slug]);

  // Look again when the page changes (a drawer opened on My shift) or another screen says so.
  const firstPath = useRef(true);
  useEffect(() => {
    if (firstPath.current) {
      firstPath.current = false;
      return;
    }
    void load();
  }, [pathname, load]);
  useEffect(() => {
    const on = () => void load();
    window.addEventListener(SHIFT_CHANGED_EVENT, on);
    return () => window.removeEventListener(SHIFT_CHANGED_EVENT, on);
  }, [load]);

  if (!me || me.departments.length === 0) return null;

  const own = me.departments.filter((d) => d.own);
  const choices = own.length > 0 ? own : me.departments;
  const required = own.some((d) => d.mode === "required");
  const current = me.shift ? me.departments.find((d) => d.key === me.shift?.department) : null;
  const currentLabel = current?.label ?? me.shiftLabel ?? me.shift?.department ?? "";

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/hotel/shifts/me", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError((data as { error?: string }).error ?? "That didn't work. Try again.");
        return null;
      }
      setMe(data as MyShift);
      router.refresh();
      return data as MyShift;
    } finally {
      setBusy(false);
    }
  }

  async function start(d: Dept) {
    // A drawer department starts by counting the float, on its own page (unless the desk shares one drawer).
    if (d.money && !d.sharedDrawer && d.moneyPath) {
      setMenuOpen(false);
      setPrompt(false);
      router.push(d.moneyPath);
      return;
    }
    const data = await post({ action: "start", department: d.key });
    if (data) {
      setMenuOpen(false);
      setPrompt(false);
      if (data.notes.length > 0 || (data.boardNotes?.length ?? 0) > 0) setNotesOpen(true);
    }
  }

  async function end() {
    const data = await post({ action: "end", note });
    if (data) {
      setEnding(false);
      setNote("");
    }
  }

  async function readNotes() {
    if (!me) return;
    if (me.notes.length) await post({ action: "read-notes", shiftIds: me.notes.map((n) => n.shiftId) });
    setNotesOpen(false);
  }

  const startList = (
    <div className="space-y-1">
      {choices.map((d) => (
        <button key={d.key} type="button" disabled={busy} onClick={() => void start(d)} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          <span>
            <span className="font-medium">{d.label}</span>
            {d.money && !d.sharedDrawer ? <span className="block text-xs text-slate-500">Starts with counting your float</span> : null}
          </span>
          {d.mode === "required" ? <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">Required</span> : null}
        </button>
      ))}
    </div>
  );

  const drawerHeld = Boolean(me.shift?.cashSessionId) && me.drawerOpen;
  const drawerPath = current?.moneyPath ?? `/hms/${slug}/frontdesk/shift`;
  // Clocked in on the clock screen: on shift, with the float still to count before taking cash.
  const floatToCount = Boolean(current?.money && !current.sharedDrawer && current.moneyPath) && !me.drawerOpen;
  const tillHeld = !drawerHeld && Boolean(me.tillOpen && me.tillPath);

  return (
    <>
      <Popover open={menuOpen} onOpenChange={(o) => { setMenuOpen(o); setError(null); }}>
        <PopoverTrigger asChild>
          {me.shift ? (
            <button type="button" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2 text-sm sm:gap-2 sm:px-3 font-medium text-emerald-800" aria-label={`On shift in ${currentLabel} since ${time(me.shift.startedAt)}`}>
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
              <span className="hidden sm:inline">On shift · {currentLabel}</span>
              <Clock className="h-4 w-4 sm:hidden" aria-hidden />
            </button>
          ) : (
            <button type="button" aria-label="Start my shift" className={`inline-flex h-10 items-center gap-2 rounded-xl border px-2.5 text-sm sm:px-3 font-medium ${required ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-700"}`}>
              <LogIn className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Start my shift</span>
            </button>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-3">
          {error ? <HmsAlert message={error} /> : null}
          {me.shift ? (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2 text-slate-700">
                <Clock className="h-4 w-4 text-slate-400" aria-hidden />
                {currentLabel}, since {time(me.shift.startedAt)}
              </p>
              {drawerHeld ? (
                <>
                  <p className="text-slate-600">You hold a cash drawer. Your shift ends when you count it and close it.</p>
                  <Link href={drawerPath} onClick={() => setMenuOpen(false)} className={`${hmsButton.primary} w-full`}>
                    Count my drawer
                  </Link>
                </>
              ) : tillHeld ? (
                <>
                  <p className="text-slate-600">You hold the till. Your shift ends when you count it and close it.</p>
                  <Link href={me.tillPath ?? "#"} onClick={() => setMenuOpen(false)} className={`${hmsButton.primary} w-full`}>
                    Count my till
                  </Link>
                </>
              ) : (
                <>
                  {floatToCount ? (
                    <Link href={drawerPath} onClick={() => setMenuOpen(false)} className={`${hmsButton.primary} w-full`}>
                      Count my float
                    </Link>
                  ) : null}
                  <button type="button" className={`${hmsButton.secondary} w-full`} onClick={() => { setMenuOpen(false); setEnding(true); }}>
                    <LogOut className="h-4 w-4" aria-hidden />
                    End my shift
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <p className="px-1 text-xs font-medium uppercase tracking-wide text-slate-500">Start my shift in</p>
              {startList}
            </div>
          )}
        </PopoverContent>
      </Popover>

      <Dialog open={prompt} onOpenChange={setPrompt}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{required ? `${me.person.name}, start your shift` : "You haven't started your shift"}</DialogTitle>
            <DialogDescription>
              {required
                ? "Your department works in shifts. Payments and other money actions wait until your shift is open. You can still look things up."
                : "Start it so the hotel knows you're on, and to see the notes the last shift left you."}
            </DialogDescription>
          </DialogHeader>
          {error ? <HmsAlert message={error} /> : null}
          {startList}
          <DialogFooter>
            <button type="button" className={hmsButton.quiet} onClick={() => setPrompt(false)}>
              Not now
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={ending} onOpenChange={(o) => { setEnding(o); setError(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>End my shift</DialogTitle>
            <DialogDescription>Anything the next person in {currentLabel} should know? They see it when they start. Leave it blank if there is nothing.</DialogDescription>
          </DialogHeader>
          {error ? <HmsAlert message={error} /> : null}
          <label className="block text-sm font-medium text-slate-800">
            Handover note
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={4} placeholder="For example: Room 204 asked for a late check-out." className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
          </label>
          <DialogFooter>
            <button type="button" className={hmsButton.secondary} onClick={() => setEnding(false)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className={hmsButton.primary} onClick={() => void end()} disabled={busy}>
              {busy ? "Ending…" : "End my shift"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={notesOpen} onOpenChange={setNotesOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Notes from the last shift</DialogTitle>
            <DialogDescription>Left for {currentLabel} by the people before you.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-80 space-y-3 overflow-y-auto">
            {me.notes.map((n) => (
              <li key={n.shiftId} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
                <p className="flex items-center gap-2 text-xs text-slate-500">
                  <StickyNote className="h-3.5 w-3.5" aria-hidden />
                  {n.userName ?? "Someone"}, ended {when(n.endedAt)}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-800">{n.note}</p>
              </li>
            ))}
          </ul>
          {me.boardNotes?.length ? (
            <div>
              <p className="text-sm font-medium text-slate-700">Still open for {currentLabel}</p>
              <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
                {me.boardNotes.map((n) => (
                  <li key={n.id} className={`rounded-xl border p-3 text-sm ${n.priority === "urgent" || n.priority === "high" ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
                    <p className="text-xs text-slate-500">
                      {n.priority} · {n.authorName}, {when(n.createdAt)}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-slate-800">{n.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <DialogFooter>
            <button type="button" className={hmsButton.primary} onClick={() => void readNotes()} disabled={busy}>
              Got it
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
