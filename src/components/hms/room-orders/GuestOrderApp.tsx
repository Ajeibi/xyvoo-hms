"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeBillTotals } from "@/lib/hms/fb-bill-rules";
import {
  declinedText,
  GUEST_LINE_NOTE_MAX,
  GUEST_LINE_QTY_MAX,
  GUEST_ORDER_LINES_MAX,
  GUEST_ORDER_NOTE_MAX,
  GUEST_ORDER_STEPS,
  GUEST_ORDERS_POLL_MS,
  type GuestMenuItem,
  type GuestOrderingContext,
  type GuestOrderView,
  type GuestPayment,
  ROOM_ORDERS_ENDPOINT,
  ROOM_ORDERS_SESSION_ENDPOINT,
  roomChargeFor,
} from "@/lib/hms/room-orders/guest-shared";
import { formatPricingAmount } from "@/lib/hms/room-pricing";

/*
 * In-room ordering for the guest (docs/HMS_ROOM_SERVICE_PLAN.md, RS-3 to RS-5). Phones first, no
 * account: the guest signs in with their room (QR card + surname, the "My stay" link, or room +
 * surname + PIN), builds a basket, chooses how to pay, and follows the order in "My orders".
 * Prices here are a guide; the server prices every order again from the menu.
 */

type Way = "qr" | "link" | "pin";

export type GuestOrderEntry = { way: "qr"; code: string; secret?: string } | { way: "link"; token: string } | { way: "pin" };

type Props = {
  hotel: { slug: string; name: string; logoUrl: string | null; basePath: string; enabled: boolean; ways: Way[] };
  entry: GuestOrderEntry;
};

type BasketLine = {
  key: string;
  itemId: string;
  name: string;
  unitPrice: number;
  optionIds: string[];
  choiceNames: string[];
  notes: string;
  quantity: number;
};

type Phase = "loading" | "signin" | "signing" | "ready" | "failed";

const BASKET_KEY = (slug: string) => `xyv-room-basket:${slug}`;

function newRef() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function lineKey(itemId: string, optionIds: string[], notes: string) {
  return [itemId, [...optionIds].sort().join(","), notes.trim()].join("|");
}

const btnPrimary =
  "inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-[var(--ro-accent)] px-5 text-base font-semibold text-white transition hover:bg-[var(--ro-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50";
const btnQuiet =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--ro-line)] bg-[var(--ro-surface)] px-4 text-sm font-medium text-[var(--ro-ink)] transition hover:border-[var(--ro-field)]";
const field =
  "block w-full rounded-xl border border-[var(--ro-field)] bg-white px-4 py-3 text-base text-[var(--ro-ink)] outline-none placeholder:text-[var(--ro-muted)]/70 focus:border-[var(--ro-accent)] focus:ring-2 focus:ring-[var(--ro-accent)]/20";

export default function GuestOrderApp({ hotel, entry }: Props) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [ctx, setCtx] = useState<GuestOrderingContext | null>(null);
  const [signInWay, setSignInWay] = useState<Way>(entry.way === "link" ? (hotel.ways.includes("pin") ? "pin" : "link") : entry.way);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [view, setView] = useState<"menu" | "orders">("menu");
  const [basket, setBasket] = useState<BasketLine[]>([]);
  const [sheet, setSheet] = useState<null | { kind: "item"; item: GuestMenuItem } | { kind: "basket" }>(null);
  const [payment, setPayment] = useState<GuestPayment>("on_delivery");
  const [orderNote, setOrderNote] = useState("");
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set when a phone signed in to one room opens another room's QR card: the room it is signed in to.
  const [otherRoom, setOtherRoom] = useState<string | null>(null);
  // One reference per basket: a second tap, or a retry after a lost answer, makes one order.
  const clientRef = useRef<string | null>(null);
  const triedLink = useRef(false);

  const money = useCallback((n: number) => formatPricingAmount(n, ctx?.hotel.currency ?? "NGN"), [ctx?.hotel.currency]);

  // The basket survives a refresh on this phone (not between stays: it's kept per tab).
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(BASKET_KEY(hotel.slug));
      if (saved) setBasket(JSON.parse(saved) as BasketLine[]);
    } catch {
      /* nothing saved */
    }
  }, [hotel.slug]);
  useEffect(() => {
    try {
      sessionStorage.setItem(BASKET_KEY(hotel.slug), JSON.stringify(basket));
    } catch {
      /* private mode */
    }
    clientRef.current = null;
  }, [basket, hotel.slug]);

  const loadContext = useCallback(async (qr?: string) => {
    const res = await fetch(qr ? `${ROOM_ORDERS_ENDPOINT}?qr=${encodeURIComponent(qr)}` : ROOM_ORDERS_ENDPOINT, { cache: "no-store", credentials: "same-origin" });
    if (res.status === 401) return "signed_out" as const;
    if (res.status === 409) {
      const body = (await res.json().catch(() => ({}))) as { otherRoom?: string };
      setOtherRoom(body.otherRoom ?? "");
      return "other_room" as const;
    }
    if (!res.ok) return "failed" as const;
    const body = (await res.json()) as GuestOrderingContext;
    setCtx(body);
    setPhase("ready");
    return "ok" as const;
  }, []);

  const signIn = useCallback(
    async (payload: Record<string, string | undefined>) => {
      setSignInError(null);
      setPhase("signing");
      try {
        const res = await fetch(ROOM_ORDERS_SESSION_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setSignInError(res.status === 429 ? "Too many tries. Please wait a few minutes, or call the front desk." : (body.error ?? "We couldn't match that room and name."));
          setPhase("signin");
          return false;
        }
        // Keep the QR code and link token out of the address bar and history.
        window.history.replaceState(null, "", hotel.basePath);
        setOtherRoom(null);
        const loaded = await loadContext();
        if (loaded !== "ok") {
          setSignInError("Signed in, but the menu didn't load. Please refresh the page.");
          setPhase("signin");
        }
        return loaded === "ok";
      } catch {
        setSignInError("No connection. Check your Wi-Fi and try again.");
        setPhase("signin");
        return false;
      }
    },
    [hotel.basePath, loadContext],
  );

  // First load: already signed in on this phone? Otherwise sign in the way the guest arrived.
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const loaded = await loadContext(entry.way === "qr" ? entry.code : undefined);
        if (stop || loaded === "ok") return;
        if (loaded === "other_room") {
          setPhase("signin");
          return;
        }
        if (loaded === "failed") {
          setPhase("failed");
          return;
        }
        if (entry.way === "link" && !triedLink.current && hotel.ways.includes("link")) {
          triedLink.current = true;
          const ok = await signIn({ way: "link", token: entry.token });
          if (!ok && !stop) setSignInError(hotel.ways.includes("pin") ? "This link no longer works. Sign in with your room number, surname and PIN." : "This link no longer works. Please call the front desk.");
          return;
        }
        setPhase("signin");
      } catch {
        if (!stop) setPhase("failed");
      }
    })();
    return () => {
      stop = true;
    };
    // Runs once per page; the entry never changes while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "My orders" follows the order: every 20s while the page is on screen, and on coming back to it.
  useEffect(() => {
    if (phase !== "ready") return;
    let busy = false;
    const refresh = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch(`${ROOM_ORDERS_ENDPOINT}?only=orders`, { cache: "no-store", credentials: "same-origin" });
        if (res.status === 401) {
          setCtx(null);
          setSignInError("You've been signed out. This happens at checkout or after a day without ordering.");
          setPhase("signin");
          return;
        }
        if (res.ok) {
          const body = (await res.json()) as { orders: GuestOrderView[] };
          setCtx((c) => (c ? { ...c, orders: body.orders } : c));
        }
      } catch {
        /* try again next time */
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(refresh, GUEST_ORDERS_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [phase]);

  // ---------------------------------------------------------------------------------------------
  // Basket

  const itemsById = useMemo(() => new Map((ctx?.categories ?? []).flatMap((c) => c.items.map((i) => [i.id, i] as const))), [ctx?.categories]);

  // Something sold out since it went in the basket: take it out and say so.
  useEffect(() => {
    if (!ctx) return;
    const gone = basket.filter((l) => !itemsById.has(l.itemId));
    if (gone.length) {
      setBasket((b) => b.filter((l) => itemsById.has(l.itemId)));
      setNotice(`${gone.map((g) => g.name).join(", ")} ${gone.length === 1 ? "is" : "are"} no longer available, so we took ${gone.length === 1 ? "it" : "them"} out of your basket.`);
    }
    // Only when the menu changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsById]);

  const addToBasket = (item: GuestMenuItem, optionIds: string[], notes: string, quantity: number) => {
    const chosen = item.choices.flatMap((g) => g.options.filter((o) => optionIds.includes(o.id)));
    const ratio = item.listPrice && item.listPrice > 0 ? item.price / item.listPrice : 1;
    const unitPrice = Math.round((item.price + chosen.reduce((s, o) => s + o.priceDelta, 0) * ratio) * 100) / 100;
    const key = lineKey(item.id, optionIds, notes);
    setBasket((b) => {
      const same = b.find((l) => l.key === key);
      if (same) return b.map((l) => (l.key === key ? { ...l, quantity: Math.min(GUEST_LINE_QTY_MAX, l.quantity + quantity) } : l));
      if (b.length >= GUEST_ORDER_LINES_MAX) return b;
      return [...b, { key, itemId: item.id, name: item.name, unitPrice, optionIds, choiceNames: chosen.map((o) => o.name), notes: notes.trim(), quantity }];
    });
    setNotice(null);
  };

  const setQty = (key: string, quantity: number) =>
    setBasket((b) => (quantity <= 0 ? b.filter((l) => l.key !== key) : b.map((l) => (l.key === key ? { ...l, quantity: Math.min(GUEST_LINE_QTY_MAX, quantity) } : l))));

  const count = basket.reduce((n, l) => n + l.quantity, 0);
  const itemsTotal = Math.round(basket.reduce((s, l) => s + l.unitPrice * l.quantity, 0) * 100) / 100;
  const fee = ctx?.deliveryFee ?? 0;
  const totals = ctx ? computeBillTotals(itemsTotal + (count ? fee : 0), ctx.billRates) : null;
  const total = totals?.total ?? itemsTotal;
  const extras = totals ? Math.round((totals.total - totals.itemsTotal) * 100) / 100 : 0;
  const roomOffer = ctx ? roomChargeFor(ctx.roomCharge, total) : { offered: false, reason: null };
  const overMax = ctx?.maxOrderAmount != null && total > ctx.maxOrderAmount;

  // Never leave "charge to room" picked when it's no longer on offer.
  useEffect(() => {
    if (payment === "room" && !roomOffer.offered) setPayment("on_delivery");
  }, [payment, roomOffer.offered]);

  const placeOrder = async () => {
    if (!ctx || !basket.length || placing) return;
    setPlacing(true);
    setPlaceError(null);
    clientRef.current ??= newRef();
    try {
      const res = await fetch(ROOM_ORDERS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          clientRef: clientRef.current,
          payment,
          notes: orderNote.trim() || null,
          lines: basket.map((l) => ({ menuItemId: l.itemId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || null })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; orders?: GuestOrderView[] };
      if (res.status === 401) {
        setSheet(null);
        setCtx(null);
        setSignInError("Please sign in again to send your order. Your basket is saved.");
        setPhase("signin");
        return;
      }
      if (!res.ok) {
        setPlaceError(body.error ?? "Your order didn't go through. Please try again.");
        // The menu or limits may have changed: load them again (the basket is checked against it).
        if (res.status === 409 || res.status === 422) void loadContext();
        return;
      }
      setBasket([]);
      setOrderNote("");
      setSheet(null);
      setCtx((c) => (c && body.orders ? { ...c, orders: body.orders } : c));
      setView("orders");
      setNotice(ctx.needsStaffAccept ? "Order sent. The hotel will accept it shortly and you'll see it here." : "Order sent to the kitchen.");
      void loadContext();
    } catch {
      // The order may have gone: the same reference is sent again on the next tap, so it can't double.
      setPlaceError("No connection. Tap again to retry; it won't order twice.");
    } finally {
      setPlacing(false);
    }
  };

  const signOut = async () => {
    // Show it straight away: on a slow connection the tap used to look like it did nothing.
    setPhase("loading");
    const res = await fetch(ROOM_ORDERS_SESSION_ENDPOINT, { method: "DELETE", credentials: "same-origin" }).catch(() => null);
    if (!res?.ok) {
      setNotice("We couldn't sign you out. Check your connection and try again.");
      setPhase("ready");
      return;
    }
    setCtx(null);
    setBasket([]);
    setOtherRoom(null);
    setSignInError(null);
    setPhase("signin");
  };

  // ---------------------------------------------------------------------------------------------

  const activeOrders = (ctx?.orders ?? []).filter((o) => o.stage !== "delivered" && o.stage !== "declined").length;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col">
      <Header hotel={hotel} room={ctx?.room.code ?? null} onSignOut={phase === "ready" ? signOut : undefined} />

      {phase === "loading" || phase === "signing" ? (
        <Centered>
          <Spinner />
          <p className="mt-3 text-sm text-[var(--ro-muted)]">{phase === "signing" ? "Signing you in…" : "Loading…"}</p>
        </Centered>
      ) : null}

      {phase === "failed" ? (
        <Centered>
          <p className="text-base font-medium">The page didn&rsquo;t load.</p>
          <button type="button" className={`${btnQuiet} mt-4`} onClick={() => window.location.reload()}>
            Try again
          </button>
        </Centered>
      ) : null}

      {phase === "signin" && otherRoom !== null ? (
        <div className="mx-4 mb-2 rounded-xl border border-[var(--ro-line)] bg-[var(--ro-surface)] p-4 text-sm">
          <p>
            This phone is signed in to {otherRoom ? `Room ${otherRoom}` : "another room"}. To order for this room, sign in below.
          </p>
          <button
            type="button"
            className={`${btnQuiet} mt-3`}
            onClick={async () => {
              setOtherRoom(null);
              setPhase("loading");
              window.history.replaceState(null, "", hotel.basePath);
              const loaded = await loadContext().catch(() => "failed" as const);
              if (loaded !== "ok") setPhase(loaded === "failed" ? "failed" : "signin");
            }}
          >
            Back to {otherRoom ? `Room ${otherRoom}` : "my room"}
          </button>
        </div>
      ) : null}

      {phase === "signin" ? (
        <SignIn hotel={hotel} entry={entry} way={signInWay} setWay={setSignInWay} error={signInError} onSubmit={signIn} />
      ) : null}

      {phase === "ready" && ctx ? (
        <>
          <nav className="sticky top-0 z-20 flex gap-1 border-b border-[var(--ro-line)] bg-[var(--ro-bg)]/95 px-4 pt-2 backdrop-blur" aria-label="Room service">
            {(["menu", "orders"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                aria-current={view === v ? "page" : undefined}
                className={`relative min-h-11 flex-1 border-b-2 px-3 text-sm font-semibold transition ${view === v ? "border-[var(--ro-accent)] text-[var(--ro-ink)]" : "border-transparent text-[var(--ro-muted)]"}`}
              >
                {v === "menu" ? "Menu" : "My orders"}
                {v === "orders" && activeOrders > 0 ? (
                  <span className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--ro-accent)] px-1.5 text-xs text-white">{activeOrders}</span>
                ) : null}
              </button>
            ))}
          </nav>

          {notice ? (
            <div role="status" className="mx-4 mt-3 flex items-start gap-3 rounded-xl bg-[var(--ro-sand)] px-4 py-3 text-sm">
              <span className="flex-1">{notice}</span>
              <button type="button" className="text-[var(--ro-muted)] underline" onClick={() => setNotice(null)}>
                OK
              </button>
            </div>
          ) : null}

          <main className="flex-1 px-4 pb-32 pt-3">
            {view === "menu" ? (
              <MenuView ctx={ctx} money={money} onPick={(item) => setSheet({ kind: "item", item })} onQuickAdd={(item) => addToBasket(item, [], "", 1)} basket={basket} />
            ) : (
              <OrdersView orders={ctx.orders} money={money} onMenu={() => setView("menu")} />
            )}
          </main>

          {view === "menu" && count > 0 ? (
            <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-lg px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button type="button" className={`${btnPrimary} justify-between shadow-lg`} onClick={() => setSheet({ kind: "basket" })}>
                <span>
                  View basket · {count} item{count === 1 ? "" : "s"}
                </span>
                <span>{money(total)}</span>
              </button>
            </div>
          ) : null}

          {sheet?.kind === "item" ? (
            <ItemSheet
              item={sheet.item}
              money={money}
              onClose={() => setSheet(null)}
              onAdd={(optionIds, notes, qty) => {
                addToBasket(sheet.item, optionIds, notes, qty);
                setSheet(null);
              }}
            />
          ) : null}

          {sheet?.kind === "basket" ? (
            <Sheet title="Your order" onClose={() => setSheet(null)}>
              {basket.length === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--ro-muted)]">Your basket is empty.</p>
              ) : (
                <div className="space-y-5">
                  <ul className="divide-y divide-[var(--ro-line)]">
                    {basket.map((l) => (
                      <li key={l.key} className="flex items-start gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{l.name}</p>
                          {l.choiceNames.length ? <p className="text-sm text-[var(--ro-muted)]">{l.choiceNames.join(", ")}</p> : null}
                          {l.notes ? <p className="text-sm italic text-[var(--ro-muted)]">&ldquo;{l.notes}&rdquo;</p> : null}
                          <p className="mt-1 text-sm">{money(l.unitPrice * l.quantity)}</p>
                        </div>
                        <Stepper value={l.quantity} onChange={(q) => setQty(l.key, q)} label={l.name} allowZero />
                      </li>
                    ))}
                  </ul>

                  <label className="block">
                    <span className="mb-1.5 block text-sm font-medium">Notes for the kitchen</span>
                    <textarea
                      className={`${field} min-h-20 resize-y`}
                      maxLength={GUEST_ORDER_NOTE_MAX}
                      value={orderNote}
                      onChange={(e) => setOrderNote(e.target.value)}
                      placeholder="No onions, 2 sets of cutlery…"
                    />
                  </label>

                  <fieldset>
                    <legend className="mb-2 text-sm font-medium">How would you like to pay?</legend>
                    <div className="space-y-2">
                      <PayChoice
                        checked={payment === "room"}
                        disabled={!roomOffer.offered}
                        onChange={() => setPayment("room")}
                        title="Charge to my room"
                        hint={roomOffer.offered ? `Added to your bill for room ${ctx.room.code} when it's delivered.` : (roomOffer.reason ?? "Not available for this stay.")}
                      />
                      <PayChoice checked={payment === "on_delivery"} onChange={() => setPayment("on_delivery")} title="Pay on delivery" hint="Cash or card (POS) when your order arrives." />
                    </div>
                  </fieldset>

                  <dl className="space-y-1 rounded-xl bg-[var(--ro-sand)] px-4 py-3 text-sm">
                    <Row label="Items" value={money(itemsTotal)} />
                    {fee > 0 ? <Row label="Delivery" value={money(fee)} /> : null}
                    {extras > 0.004 ? <Row label="Service charge and taxes" value={money(extras)} /> : null}
                    <Row label="Total" value={money(total)} strong />
                  </dl>

                  {overMax ? (
                    <p className="text-sm text-red-700">The hotel takes orders up to {money(ctx.maxOrderAmount!)} from a room. Please make this one smaller.</p>
                  ) : null}
                  {!ctx.open ? <p className="text-sm text-red-700">{ctx.closedReason}</p> : null}
                  {placeError ? (
                    <p role="alert" className="text-sm text-red-700">
                      {placeError}
                    </p>
                  ) : null}

                  <button type="button" className={btnPrimary} disabled={placing || !ctx.open || overMax} onClick={placeOrder}>
                    {placing ? "Sending…" : `Place order · ${money(total)}`}
                  </button>
                  <p className="text-center text-xs text-[var(--ro-muted)]">
                    {ctx.needsStaffAccept ? "The hotel confirms each order before it's made. " : ""}Nothing is paid online.
                  </p>
                </div>
              )}
            </Sheet>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// -----------------------------------------------------------------------------------------------
// Pieces

function Header({ hotel, room, onSignOut }: { hotel: Props["hotel"]; room: string | null; onSignOut?: () => void }) {
  return (
    <header className="flex items-center gap-3 px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))]">
      {hotel.logoUrl ? (
        // A tenant's uploaded logo from any storage host, so a plain img rather than next/image.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={hotel.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-contain" />
      ) : (
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--ro-accent)] text-lg font-semibold text-white">
          {hotel.name.charAt(0).toUpperCase()}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-base font-semibold leading-tight">{hotel.name}</p>
        <p className="text-sm text-[var(--ro-muted)]">{room ? `Room service · Room ${room}` : "Room service"}</p>
      </div>
      {onSignOut ? (
        <button type="button" onClick={onSignOut} className="text-sm text-[var(--ro-muted)] underline underline-offset-2">
          Sign out
        </button>
      ) : null}
    </header>
  );
}

function SignIn({
  hotel,
  entry,
  way,
  setWay,
  error,
  onSubmit,
}: {
  hotel: Props["hotel"];
  entry: GuestOrderEntry;
  way: Way;
  setWay: (w: Way) => void;
  error: string | null;
  onSubmit: (payload: Record<string, string | undefined>) => Promise<boolean>;
}) {
  const [surname, setSurname] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [pin, setPin] = useState("");

  if (!hotel.enabled) {
    return (
      <Centered>
        <p className="text-base font-medium">Ordering from your room isn&rsquo;t available right now.</p>
        <p className="mt-2 text-sm text-[var(--ro-muted)]">Please call the front desk to order.</p>
      </Centered>
    );
  }

  const canQr = entry.way === "qr" && hotel.ways.includes("qr");
  const canPin = hotel.ways.includes("pin");
  const showing: Way = way === "qr" && canQr ? "qr" : canPin ? "pin" : canQr ? "qr" : "link";

  if (showing === "link") {
    return (
      <Centered>
        <p className="text-base font-medium">Scan the QR card in your room to order.</p>
        {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
        <p className="mt-2 text-sm text-[var(--ro-muted)]">Or call the front desk.</p>
      </Centered>
    );
  }

  return (
    <main className="px-4 pb-10 pt-4">
      <h1 className="text-2xl font-semibold tracking-tight">Order to your room</h1>
      <p className="mt-1 text-sm text-[var(--ro-muted)]">
        {showing === "qr" ? "Type the surname of anyone staying in this room." : "Use your room number, a surname on the booking, and the 4-digit PIN from your key-card sleeve."}
      </p>

      <form
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (showing === "qr" && entry.way === "qr") void onSubmit({ way: "qr", code: entry.code, secret: entry.secret, surname: surname.trim() });
          else void onSubmit({ way: "pin", roomCode: roomCode.trim(), surname: surname.trim(), pin: pin.trim() });
        }}
      >
        {showing === "pin" ? (
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Room number</span>
            <input className={field} value={roomCode} onChange={(e) => setRoomCode(e.target.value)} inputMode="text" autoComplete="off" maxLength={20} required />
          </label>
        ) : null}
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Surname</span>
          <input className={field} value={surname} onChange={(e) => setSurname(e.target.value)} autoComplete="family-name" autoCapitalize="words" maxLength={80} required />
        </label>
        {showing === "pin" ? (
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">PIN</span>
            <input
              className={`${field} tracking-[0.4em]`}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
              inputMode="numeric"
              pattern="\d{4}"
              autoComplete="one-time-code"
              required
            />
          </label>
        ) : null}

        {error ? (
          <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </p>
        ) : null}

        <button type="submit" className={btnPrimary} disabled={!surname.trim() || (showing === "pin" && (!roomCode.trim() || pin.length !== 4))}>
          Continue
        </button>
      </form>

      {showing === "qr" && canPin ? (
        <button type="button" className="mt-6 text-sm text-[var(--ro-muted)] underline underline-offset-2" onClick={() => setWay("pin")}>
          Sign in with room number and PIN instead
        </button>
      ) : null}
      {showing === "pin" && canQr ? (
        <button type="button" className="mt-6 text-sm text-[var(--ro-muted)] underline underline-offset-2" onClick={() => setWay("qr")}>
          Back to the room card
        </button>
      ) : null}
      <p className="mt-8 text-xs text-[var(--ro-muted)]">No account needed. You stay signed in on this phone until checkout.</p>
    </main>
  );
}

function MenuView({
  ctx,
  money,
  basket,
  onPick,
  onQuickAdd,
}: {
  ctx: GuestOrderingContext;
  money: (n: number) => string;
  basket: BasketLine[];
  onPick: (item: GuestMenuItem) => void;
  onQuickAdd: (item: GuestMenuItem) => void;
}) {
  const inBasket = (id: string) => basket.filter((l) => l.itemId === id).reduce((n, l) => n + l.quantity, 0);
  return (
    <div>
      {ctx.room.guestFirstName ? <p className="mb-3 text-base">Hello {ctx.room.guestFirstName}, what can we bring you?</p> : null}
      {!ctx.open ? (
        <div className="mb-4 rounded-xl border border-[var(--ro-line)] bg-[var(--ro-surface)] px-4 py-3 text-sm">
          <p className="font-medium">{ctx.closedReason}</p>
          <p className="mt-1 text-[var(--ro-muted)]">You can still look at the menu.</p>
        </div>
      ) : ctx.hours ? (
        <p className="mb-3 text-sm text-[var(--ro-muted)]">Taking orders {ctx.hours}.</p>
      ) : null}

      {ctx.categories.length > 1 ? (
        <div className="-mx-4 mb-2 flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
          {ctx.categories.map((c) => (
            <a key={c.id} href={`#cat-${c.id}`} className="shrink-0 rounded-full border border-[var(--ro-line)] bg-[var(--ro-surface)] px-4 py-2 text-sm font-medium">
              {c.name}
            </a>
          ))}
        </div>
      ) : null}

      {ctx.categories.map((c) => (
        <section key={c.id} id={`cat-${c.id}`} className="scroll-mt-16 pt-3">
          <h2 className="mb-2 text-lg font-semibold">{c.name}</h2>
          <ul className="space-y-2">
            {c.items.map((item) => {
              const n = inBasket(item.id);
              return (
                <li key={item.id} className="flex items-start gap-3 rounded-2xl border border-[var(--ro-line)] bg-[var(--ro-surface)] p-4">
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onPick(item)} disabled={!ctx.open}>
                    <p className="font-medium">{item.name}</p>
                    {item.description ? <p className="mt-0.5 line-clamp-2 text-sm text-[var(--ro-muted)]">{item.description}</p> : null}
                    <p className="mt-1.5 text-sm font-semibold">
                      {money(item.price)}
                      {item.listPrice != null && item.listPrice !== item.price ? <span className="ml-2 font-normal text-[var(--ro-muted)] line-through">{money(item.listPrice)}</span> : null}
                    </p>
                  </button>
                  {ctx.open ? (
                    <button
                      type="button"
                      aria-label={`Add ${item.name}`}
                      onClick={() => (item.choices.length ? onPick(item) : onQuickAdd(item))}
                      className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ro-accent)] px-3 text-sm font-semibold text-white"
                    >
                      {n > 0 ? `${n} +` : "Add"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ItemSheet({
  item,
  money,
  onClose,
  onAdd,
}: {
  item: GuestMenuItem;
  money: (n: number) => string;
  onClose: () => void;
  onAdd: (optionIds: string[], notes: string, qty: number) => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [notes, setNotes] = useState("");
  const [qty, setQty] = useState(1);

  const missing = item.choices.find((g) => (picked[g.id]?.length ?? 0) < g.min);
  const optionIds = Object.values(picked).flat();
  const ratio = item.listPrice && item.listPrice > 0 ? item.price / item.listPrice : 1;
  const unit = item.price + item.choices.flatMap((g) => g.options).filter((o) => optionIds.includes(o.id)).reduce((s, o) => s + o.priceDelta, 0) * ratio;

  const toggle = (groupId: string, optionId: string, max: number | null) =>
    setPicked((p) => {
      const now = p[groupId] ?? [];
      if (now.includes(optionId)) return { ...p, [groupId]: now.filter((id) => id !== optionId) };
      if (max === 1) return { ...p, [groupId]: [optionId] };
      if (max != null && now.length >= max) return p;
      return { ...p, [groupId]: [...now, optionId] };
    });

  return (
    <Sheet title={item.name} onClose={onClose}>
      {item.description ? <p className="-mt-2 mb-4 text-sm text-[var(--ro-muted)]">{item.description}</p> : null}
      <div className="space-y-5">
        {item.choices.map((g) => (
          <fieldset key={g.id}>
            <legend className="mb-2 flex w-full items-baseline justify-between text-sm font-medium">
              <span>{g.name}</span>
              <span className="text-xs font-normal text-[var(--ro-muted)]">{choiceRule(g.min, g.max)}</span>
            </legend>
            <div className="space-y-1.5">
              {g.options.map((o) => {
                const on = (picked[g.id] ?? []).includes(o.id);
                return (
                  <label key={o.id} className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-4 ${on ? "border-[var(--ro-accent)] bg-[var(--ro-sand)]" : "border-[var(--ro-line)] bg-white"}`}>
                    <input
                      type={g.max === 1 ? "radio" : "checkbox"}
                      name={`g-${g.id}`}
                      checked={on}
                      onChange={() => toggle(g.id, o.id, g.max)}
                      onClick={() => {
                        // A radio can be tapped again to clear an optional choice.
                        if (g.max === 1 && on && g.min === 0) toggle(g.id, o.id, g.max);
                      }}
                      className="h-5 w-5 accent-[var(--ro-accent)]"
                    />
                    <span className="flex-1">{o.name}</span>
                    {o.priceDelta ? <span className="text-sm text-[var(--ro-muted)]">{o.priceDelta > 0 ? "+" : "−"}{money(Math.abs(o.priceDelta))}</span> : null}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}

        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Anything to change?</span>
          <input className={field} value={notes} maxLength={GUEST_LINE_NOTE_MAX} onChange={(e) => setNotes(e.target.value)} placeholder="No onions, sauce on the side…" />
        </label>

        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">How many?</span>
          <Stepper value={qty} onChange={setQty} label={item.name} />
        </div>

        <button type="button" className={btnPrimary} disabled={Boolean(missing)} onClick={() => onAdd(optionIds, notes, qty)}>
          {missing ? `Choose ${missing.name.toLowerCase()}` : `Add ${qty} · ${money(Math.round(unit * qty * 100) / 100)}`}
        </button>
      </div>
    </Sheet>
  );
}

function choiceRule(min: number, max: number | null) {
  if (min > 0 && max === min) return min === 1 ? "Choose 1" : `Choose ${min}`;
  if (min > 0 && max != null) return `Choose ${min} to ${max}`;
  if (min > 0) return `Choose at least ${min}`;
  if (max != null) return max === 1 ? "Optional" : `Optional, up to ${max}`;
  return "Optional";
}

function OrdersView({ orders, money, onMenu }: { orders: GuestOrderView[]; money: (n: number) => string; onMenu: () => void }) {
  if (!orders.length) {
    return (
      <div className="py-16 text-center">
        <p className="text-base font-medium">No orders yet.</p>
        <button type="button" className={`${btnQuiet} mt-4`} onClick={onMenu}>
          See the menu
        </button>
      </div>
    );
  }
  return (
    <ul className="space-y-3">
      {orders.map((o) => (
        <li key={o.id} className="rounded-2xl border border-[var(--ro-line)] bg-[var(--ro-surface)] p-4">
          <div className="flex items-baseline justify-between gap-3">
            <p className="font-semibold">Order {o.number}</p>
            <p className="text-sm text-[var(--ro-muted)]">{new Date(o.placedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
          </div>

          {o.stage === "declined" ? (
            <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-800">{declinedText(o.declinedReason)}</p>
          ) : (
            <StatusSteps stage={o.stage} />
          )}

          <ul className="mt-3 space-y-1 text-sm">
            {o.lines.map((l, i) => (
              <li key={i}>
                <span className="font-medium">{l.quantity} ×</span> {l.name}
                {l.choices.length ? <span className="text-[var(--ro-muted)]"> ({l.choices.join(", ")})</span> : null}
                {l.notes ? <span className="block pl-5 italic text-[var(--ro-muted)]">&ldquo;{l.notes}&rdquo;</span> : null}
              </li>
            ))}
          </ul>
          {o.notes ? <p className="mt-2 text-sm italic text-[var(--ro-muted)]">Note: {o.notes}</p> : null}
          <div className="mt-3 flex items-baseline justify-between border-t border-[var(--ro-line)] pt-3 text-sm">
            <span className="text-[var(--ro-muted)]">{o.payment === "room" ? "Charge to room" : "Pay on delivery"}</span>
            <span className="font-semibold">{money(o.total)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function StatusSteps({ stage }: { stage: GuestOrderView["stage"] }) {
  const at = GUEST_ORDER_STEPS.findIndex((s) => s.stage === stage);
  const current = GUEST_ORDER_STEPS[at]?.label ?? "Received";
  return (
    <div className="mt-3">
      <p className="text-sm font-semibold text-[var(--ro-accent)]" aria-live="polite">
        {current}
      </p>
      <ol className="mt-2 flex gap-1" aria-label={`Order status: ${current}`}>
        {GUEST_ORDER_STEPS.map((s, i) => (
          <li key={s.stage} className="flex-1">
            <span className={`block h-1.5 rounded-full ${i <= at ? "bg-[var(--ro-accent)]" : "bg-[var(--ro-line)]"}`} />
            <span className={`mt-1 block text-[10px] leading-tight ${i === at ? "font-semibold text-[var(--ro-ink)]" : "text-[var(--ro-muted)]"}`}>{s.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function PayChoice({ checked, disabled, onChange, title, hint }: { checked: boolean; disabled?: boolean; onChange: () => void; title: string; hint: string }) {
  return (
    <label
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 ${disabled ? "cursor-not-allowed border-[var(--ro-line)] bg-[var(--ro-sand)]/50 opacity-70" : checked ? "cursor-pointer border-[var(--ro-accent)] bg-[var(--ro-sand)]" : "cursor-pointer border-[var(--ro-line)] bg-white"}`}
    >
      <input type="radio" name="payment" checked={checked} disabled={disabled} onChange={onChange} className="mt-0.5 h-5 w-5 accent-[var(--ro-accent)]" />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="block text-sm text-[var(--ro-muted)]">{hint}</span>
      </span>
    </label>
  );
}

function Stepper({ value, onChange, label, allowZero }: { value: number; onChange: (n: number) => void; label: string; allowZero?: boolean }) {
  const min = allowZero ? 0 : 1;
  return (
    <div className="flex shrink-0 items-center rounded-full border border-[var(--ro-line)] bg-white">
      <button type="button" aria-label={value === 1 && allowZero ? `Remove ${label}` : `One less ${label}`} className="h-11 w-11 text-lg" onClick={() => onChange(Math.max(min, value - 1))}>
        −
      </button>
      <span className="w-6 text-center text-sm font-semibold" aria-live="polite">
        {value}
      </span>
      <button type="button" aria-label={`One more ${label}`} className="h-11 w-11 text-lg disabled:opacity-40" disabled={value >= GUEST_LINE_QTY_MAX} onClick={() => onChange(Math.min(GUEST_LINE_QTY_MAX, value + 1))}>
        +
      </button>
    </div>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--ro-bg)] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="inline-flex h-11 w-11 items-center justify-center rounded-full text-xl text-[var(--ro-muted)]">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "border-t border-[var(--ro-line)] pt-1.5 text-base font-semibold" : ""}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">{children}</div>;
}

function Spinner() {
  return <span aria-hidden className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--ro-line)] border-t-[var(--ro-accent)]" />;
}
