"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, Lock, UserRound, X } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { getPinVault } from "@/lib/hms/pwa/offline/offline-pins";
import { holdPageLoads, lockOnDevice, markScreenLocked, pageUser, rememberLocked, rememberOpened, watchDeviceLock } from "@/lib/hms/pwa/device-lock";
import { liftLockCover } from "@/lib/hms/pwa/lock-cover";

export type LockPerson = {
  userId: string;
  name: string;
  department: string;
  /** A point of sale's own name, else the department. */
  departmentName?: string;
  staffLevel: "hod" | "staff";
  hasPin: boolean;
  pinLocked: boolean;
};

type Props = {
  slug: string;
  /** Shown as a full-screen lock the person cannot dismiss. */
  locked: boolean;
  people: LockPerson[];
  /** The signed-in login. When locked, only this person is offered. */
  lockUserId?: string;
  /** Lock after this many idle minutes; 0 means never. */
  idleMinutes: number;
  /** Opened from the account menu: pick a person and enter their PIN. */
  switchOpen: boolean;
  onSwitchClose: () => void;
  pinOpen: boolean;
  onPinClose: () => void;
};

const SET_PIN_FLAG = "hms-set-pin-after-unlock";
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "mousemove", "scroll", "touchstart"] as const;

export default function LockScreen({ slug, locked, people, lockUserId, idleMinutes, switchOpen, onSwitchClose, pinOpen, onPinClose }: Props) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Locked over the open page, which stays as it is underneath so nothing half-filled is lost.
  const [lockedHere, setLockedHere] = useState(false);
  // Just unlocked in place: the server's "locked" from a refresh made meanwhile no longer counts.
  const [opened, setOpened] = useState(false);
  const isLocked = lockedHere || (locked && !opened);
  const lockedRef = useRef(isLocked);
  /** Whose page is underneath. Only they get it back as it was. */
  const pageOf = useRef<string | null>(null);
  useEffect(() => {
    lockedRef.current = isLocked;
    markScreenLocked(isLocked);
  }, [isLocked]);
  // Only for a moment, though: a "locked" the server still sends after that is a new lock.
  useEffect(() => {
    if (!opened) return;
    const t = window.setTimeout(() => setOpened(false), 30_000);
    return () => window.clearTimeout(t);
  }, [opened]);

  const lockHere = useCallback(() => {
    if (lockedRef.current) return;
    lockedRef.current = true;
    markScreenLocked(true);
    pageOf.current = pageUser();
    setOpened(false);
    setLockedHere(true);
  }, []);

  /** Someone proved who they are. Their own page is still here; anyone else gets a fresh one. */
  const unlocked = useCallback(
    (userId: string | null) => {
      if (!lockedHere || !userId || userId !== pageOf.current) {
        window.location.reload();
        return;
      }
      setLockedHere(false);
      setOpened(true);
      router.refresh();
    },
    [lockedHere, router],
  );

  // The lock is remembered on the device, so other tabs and saved copies of pages show it too (and stop showing it).
  useEffect(
    () =>
      watchDeviceLock(slug, () => {
        const lock = lockOnDevice(slug);
        if (lock.locked) return lockHere();
        liftLockCover();
        if (lockedHere && lock.openedBy) unlocked(lock.openedBy);
      }),
    [slug, lockHere, lockedHere, unlocked],
  );

  // Someone took the keys with no connection (OF-8): the screen is theirs until the connection is back.
  const [offlineActing, setOfflineActing] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    let tries = 0;
    // The offline layer registers its PIN list a moment after the page starts.
    const attach = () => {
      const vault = getPinVault(slug);
      if (!vault) {
        if (live && tries++ < 30) window.setTimeout(attach, 1000);
        return;
      }
      const sync = () => void vault.actingPerson().then((p) => live && setOfflineActing(p?.name ?? null));
      sync();
      off = vault.subscribe(sync);
    };
    attach();
    // Back online: the page reloads so the server's own view of who holds the keys takes over.
    const released = (e: Event) => {
      // While locked the lock simply shows again, over the page as it was left.
      if ((e as CustomEvent<{ slug: string }>).detail?.slug === slug && !lockedRef.current) window.location.reload();
    };
    window.addEventListener("hms:offline-acting-released", released);
    return () => {
      live = false;
      off?.();
      window.removeEventListener("hms:offline-acting-released", released);
    };
  }, [slug]);

  // Someone holds the keys offline, so no lock is drawn: the page is theirs to see.
  const actingRef = useRef(false);
  const releaseLoads = useRef<(() => void) | null>(null);
  useEffect(() => {
    const hold = holdPageLoads(() => actingRef.current);
    releaseLoads.current = hold.release;
    return hold.stop;
  }, []);
  useEffect(() => {
    actingRef.current = Boolean(offlineActing);
    if (!offlineActing) return;
    liftLockCover();
    releaseLoads.current?.();
  }, [offlineActing]);

  const lockNow = useCallback(async () => {
    // Offline, the person who took the keys on this device gives them back; the lock shows again.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await getPinVault(slug)?.releaseActing();
      return;
    }
    // From now, not from the answer: a refresh made in between would already come back locked and empty.
    markScreenLocked(true);
    try {
      const res = await fetch("/api/hotel/session/lock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      if (!res.ok) return;
      rememberLocked(slug, res.headers.get("date"));
      lockHere();
    } catch {
      /* offline: stay as we are */
    } finally {
      if (!lockedRef.current) markScreenLocked(false);
    }
  }, [slug, lockHere]);

  // Lock the screen after a quiet spell. Only runs while unlocked.
  useEffect(() => {
    if (isLocked || idleMinutes <= 0) return;
    const ms = idleMinutes * 60_000;
    let lastActivity = Date.now();
    // A screen waiting on something it can't get back after a reload (a payment awaiting accounting) holds
    // the idle lock off; the timer starts over instead.
    const held = () => Boolean(document.documentElement.dataset.hmsLockHold);
    const reset = () => {
      lastActivity = Date.now();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => (held() ? reset() : void lockNow()), ms);
    };
    // An installed app left open for days is often frozen by the phone or computer, so its timer can lag or
    // never fire. When the window comes back to the front, compare against the clock instead of the timer.
    const onBack = () => {
      if (document.visibilityState === "visible" && Date.now() - lastActivity >= ms && !held()) void lockNow();
    };
    reset();
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, reset, { passive: true });
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, reset);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [isLocked, idleMinutes, lockNow]);

  // After a password unlock the person has no PIN yet: open "My PIN" straight away.
  const [autoPin, setAutoPin] = useState(false);
  useEffect(() => {
    if (isLocked) return;
    try {
      if (sessionStorage.getItem(SET_PIN_FLAG) === slug) {
        sessionStorage.removeItem(SET_PIN_FLAG);
        setAutoPin(true);
      }
    } catch {
      /* storage unavailable */
    }
  }, [isLocked, slug]);

  const offlineBadge = offlineActing ? (
    <div className="fixed bottom-4 left-1/2 z-[190] flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-lg">
      <UserRound className="h-3.5 w-3.5" />
      {offlineActing} has the keys (offline)
      <button type="button" onClick={() => void getPinVault(slug)?.releaseActing()} className="ml-1 rounded-full bg-white/15 px-2 py-0.5 hover:bg-white/25">
        Lock
      </button>
    </div>
  ) : null;

  if (isLocked && !offlineActing) {
    const mine = lockUserId ? people.filter((p) => p.userId === lockUserId) : people;
    return <PersonPicker slug={slug} people={mine} dismissible={false} overPage={lockedHere} onClose={() => {}} onUnlocked={unlocked} />;
  }
  return (
    <>
      {offlineBadge}
      {switchOpen ? <PersonPicker slug={slug} people={people} dismissible onClose={onSwitchClose} onUnlocked={() => window.location.reload()} /> : null}
      {pinOpen || autoPin ? (
        <MyPinPanel
          slug={slug}
          onClose={() => {
            setAutoPin(false);
            onPinClose();
          }}
        />
      ) : null}
    </>
  );
}

function Overlay({ children, dismissible, onClose }: { children: React.ReactNode; dismissible: boolean; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center overflow-y-auto bg-slate-900/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        {dismissible ? (
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/**
 * The lock over a page that is still open. A native modal dialog sits above everything, including any other dialog
 * left open, and nothing under it can be clicked, typed in or reached with Tab. It can't be dismissed.
 */
function LockOverPage({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const show = () => {
      if (dialog.isConnected && !dialog.open) dialog.showModal();
    };
    show();
    liftLockCover();
    dialog.addEventListener("close", show);
    // Escape would close this, or the dialog left open underneath.
    const noEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", noEscape, true);
    return () => {
      window.removeEventListener("keydown", noEscape, true);
      dialog.removeEventListener("close", show);
      // Closing hands the cursor back to the box it was in.
      if (dialog.open) dialog.close();
    };
  }, []);
  // Kept from the page: a dialog left open underneath closes itself on a click or a focus outside it.
  const keep = (e: React.SyntheticEvent) => e.stopPropagation();
  return createPortal(
    <dialog
      ref={ref}
      aria-label="Screen locked"
      onCancel={(e) => e.preventDefault()}
      onPointerDown={keep}
      onMouseDown={keep}
      onTouchStart={keep}
      onClick={keep}
      onKeyDown={keep}
      onFocus={keep}
      className="pointer-events-auto fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-slate-900/70 p-0 backdrop-blur-sm backdrop:bg-transparent"
    >
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">{children}</div>
      </div>
    </dialog>,
    document.body,
  );
}

type PickerProps = {
  slug: string;
  people: LockPerson[];
  dismissible: boolean;
  /** Locked over a page that is still open. */
  overPage?: boolean;
  onClose: () => void;
  onUnlocked: (userId: string | null) => void;
};

function PersonPicker({ slug, people, dismissible, overPage = false, onClose, onUnlocked }: PickerProps) {
  const [picked, setPicked] = useState<LockPerson | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // No connection: the PIN is checked on this device instead (offline plan OF-8).
  const switchOffline = async (person: LockPerson) => {
    const vault = getPinVault(slug);
    if (!vault) return setError("We couldn't reach the server. Try again.");
    const result = await vault.switchTo(person.userId, pin);
    setPin("");
    if (!result.ok) return setError(result.message);
    toastSuccess(`${result.name} has the keys. You're offline, so the PIN was checked on this device.`);
    onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!picked) return;
    setError("");
    setBusy(true);
    try {
      if (typeof navigator !== "undefined" && !navigator.onLine) return await switchOffline(picked);
      let res: Response;
      try {
        res = await fetch("/api/hotel/session/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug, userId: picked.userId, pin }),
        });
      } catch {
        return await switchOffline(picked);
      }
      // The app's worker answers 503 when the server can't be reached.
      if (res.status === 503 || res.status === 504) return await switchOffline(picked);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Unable to switch.");
        setPin("");
        return;
      }
      await getPinVault(slug)?.releaseActing();
      rememberOpened(slug, picked.userId);
      onUnlocked(picked.userId);
    } catch {
      setError("We couldn't reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <>
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-slate-700">
          <Lock className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{dismissible ? "Switch user" : "Screen locked"}</h2>
          <p className="text-sm text-slate-500">{picked ? `Enter ${picked.name}'s PIN.` : "Pick your name, then enter your PIN."}</p>
        </div>
      </div>

      {!picked ? (
        <ul className="max-h-80 space-y-2 overflow-y-auto">
          {people.length === 0 ? <li className="text-sm text-slate-500">Nobody can unlock this screen. Sign out and sign in again.</li> : null}
          {people.map((p) => {
            const unavailable = !p.hasPin || p.pinLocked;
            return (
              <li key={p.userId}>
                <button
                  type="button"
                  disabled={unavailable}
                  onClick={() => {
                    setPicked(p);
                    setPin("");
                    setError("");
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <UserRound className="h-4 w-4 text-slate-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-900">{p.name}</span>
                    <span className="block text-xs text-slate-500">
                      {[p.departmentName ?? p.department, p.staffLevel === "hod" ? "Head" : null].filter(Boolean).join(" · ")}
                      {!p.hasPin ? " · no PIN yet" : p.pinLocked ? " · PIN locked, ask the head" : ""}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <input
            autoFocus
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            placeholder="PIN"
            className="h-11 w-full rounded-xl border border-slate-200 px-3 text-center text-lg tracking-[0.4em] outline-none focus:border-blue-300"
          />
          {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
          <div className="flex gap-2">
            <button type="button" onClick={() => setPicked(null)} className="h-10 flex-1 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Back
            </button>
            <button type="submit" disabled={busy || pin.length < 4} className="h-10 flex-1 rounded-xl bg-blue-600 text-sm font-semibold text-white disabled:opacity-50">
              {busy ? "Checking…" : "Unlock"}
            </button>
          </div>
        </form>
      )}
      {!picked && error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}
      {!dismissible && !picked && people.length > 0 && people.every((p) => !p.hasPin || p.pinLocked) ? <PasswordUnlock slug={slug} userId={people[0]?.userId ?? null} onUnlocked={onUnlocked} /> : null}
      {!dismissible ? (
        <form action="/auth/logout" method="post" className="mt-4 border-t border-slate-100 pt-3 text-center">
          <button type="submit" className="text-sm font-medium text-slate-500 hover:text-slate-800">
            Sign out instead
          </button>
        </form>
      ) : null}
    </>
  );
  if (overPage) return <LockOverPage>{body}</LockOverPage>;
  return (
    <Overlay dismissible={dismissible} onClose={onClose}>
      {body}
    </Overlay>
  );
}

/** For someone with no working PIN: prove who they are with this login's password, then set a PIN. */
function PasswordUnlock({ slug, userId, onUnlocked }: { slug: string; userId: string | null; onUnlocked: (userId: string | null) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/hotel/session/unlock-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Unable to unlock.");
        setPassword("");
        return;
      }
      try {
        sessionStorage.setItem(SET_PIN_FLAG, slug);
      } catch {
        /* storage unavailable */
      }
      rememberOpened(slug, userId);
      onUnlocked(userId);
    } catch {
      setError("We couldn't reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 space-y-2 border-t border-slate-100 pt-4">
      <p className="text-sm text-slate-600">No PIN to enter? Unlock with your account password, then set a PIN.</p>
      <input
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Account password"
        className="h-11 w-full rounded-xl border border-slate-200 px-3 outline-none focus:border-blue-300"
      />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <button type="submit" disabled={busy || !password} className="h-10 w-full rounded-xl bg-blue-600 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? "Checking…" : "Unlock with password"}
      </button>
    </form>
  );
}

function MyPinPanel({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (pin !== confirm) return setError("The two PINs don't match.");
    setBusy(true);
    try {
      const res = await fetch("/api/hotel/staff/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Unable to save the PIN.");
        toastError("PIN not saved", data.error || "Please try again.");
        return;
      }
      toastSuccess("PIN saved");
      onClose();
    } catch {
      setError("The connection dropped, so we can't tell if the PIN was saved. Save it again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay dismissible onClose={onClose}>
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-slate-700">
          <KeyRound className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">My PIN</h2>
          <p className="text-sm text-slate-500">4 to 6 digits. Used to unlock the screen and to approve actions. Keep it to yourself.</p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-3">
        <input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="New PIN" className="h-11 w-full rounded-xl border border-slate-200 px-3 outline-none focus:border-blue-300" />
        <input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))} placeholder="Confirm PIN" className="h-11 w-full rounded-xl border border-slate-200 px-3 outline-none focus:border-blue-300" />
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <button type="submit" disabled={busy || pin.length < 4} aria-busy={busy} className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {busy ? "Saving…" : "Save PIN"}
        </button>
      </form>
    </Overlay>
  );
}
