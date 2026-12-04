"use client";

import { useState } from "react";
import Link from "next/link";
import { BedDouble, Loader2, Phone, Printer } from "lucide-react";
import type { RoomOrderSettings, RoomOrderWay } from "@/lib/hms/room-orders/settings";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { HmsAlert, HmsCard, HmsField, HmsPageHeader, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { cn } from "@/lib/utils";

const WAYS: { key: Exclude<RoomOrderWay, "pin">; label: string; hint: string }[] = [
  { key: "qr", label: "Hotel QR card", hint: "One code for the whole hotel. The guest scans it and types their room number and surname." },
  { key: "link", label: "\"My stay\" link", hint: "Sent to the guest at check-in. Opens the menu already signed in." },
];

type Outlet = { id: string; name: string; outlet_type: string; is_active: boolean };
type Room = { id: string; roomCode: string; floor: number | null; extension: string | null };

/**
 * Restaurant & Bar settings → Room service (docs/HMS_ROOM_SERVICE_PLAN.md, RS-8): switch ordering
 * from rooms on, choose the outlet, hours, ways in, charge to room, order limit and whether staff
 * must accept each order; and each room's phone extension for "Call room".
 */
export function RoomServiceSettingsClient({
  slug,
  currency,
  initial,
  outlets,
  rooms,
  canConfigure,
  migrationMissing,
}: {
  slug: string;
  currency: string;
  initial: RoomOrderSettings;
  outlets: Outlet[];
  rooms: Room[];
  canConfigure: boolean;
  migrationMissing: boolean;
}) {
  const [s, setS] = useState(initial);
  const [alwaysOpen, setAlwaysOpen] = useState(!initial.hoursOpen);
  const [open, setOpen] = useState(initial.hoursOpen ?? "07:00");
  const [close, setClose] = useState(initial.hoursClose ?? "23:00");
  const [maxOrder, setMaxOrder] = useState(initial.maxOrderAmount ? String(initial.maxOrderAmount) : "");
  const [fee, setFee] = useState(initial.deliveryFee ? String(initial.deliveryFee) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [savedExt, setSavedExt] = useState<Record<string, string>>(() => Object.fromEntries(rooms.map((r) => [r.id, r.extension ?? ""])));
  const [ext, setExt] = useState<Record<string, string>>(savedExt);
  const [savingExt, setSavingExt] = useState(false);
  const [extError, setExtError] = useState("");
  const changedExt = rooms.filter((r) => (savedExt[r.id] ?? "") !== (ext[r.id] ?? "").trim());

  const set = <K extends keyof RoomOrderSettings>(key: K, value: RoomOrderSettings[K]) => setS((prev) => ({ ...prev, [key]: value }));
  const disabled = saving || !canConfigure;

  const save = async () => {
    setError("");
    if (s.enabled && !s.outletId) {
      setError("Choose the outlet that takes orders from rooms before switching it on.");
      return;
    }
    if (!s.acceptWays.some((w) => w === "qr" || w === "link")) {
      setError("Keep at least one way for guests to sign in.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/hotel/fb/room-orders/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          settings: {
            enabled: s.enabled,
            outletId: s.outletId,
            allowRoomCharge: s.allowRoomCharge,
            acceptWays: s.acceptWays.filter((w) => w !== "pin"),
            askPin: s.askPin,
            hoursOpen: alwaysOpen ? null : open,
            hoursClose: alwaysOpen ? null : close,
            maxOrderAmount: maxOrder.trim() ? Number(maxOrder) : null,
            needsStaffAccept: s.needsStaffAccept,
            deliveryFee: fee.trim() ? Number(fee) : null,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not save. Try again.");
        return;
      }
      setS(data.settings);
      toastSuccess("Room service saved", data.settings.enabled ? "Guests can order from their rooms." : "Ordering from rooms is off.");
    } catch {
      toastError("Could not save", "Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const saveExtensions = async () => {
    setSavingExt(true);
    setExtError("");
    try {
      const res = await fetch("/api/hotel/fb/room-orders/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, extensions: changedExt.map((r) => ({ roomUnitId: r.id, extension: (ext[r.id] ?? "").trim() || null })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setExtError(data.error ?? "Could not save. Try again.");
        return;
      }
      setSavedExt((prev) => ({ ...prev, ...Object.fromEntries(changedExt.map((r) => [r.id, (ext[r.id] ?? "").trim()])) }));
      toastSuccess("Extensions saved");
    } catch {
      toastError("Could not save", "Check your connection and try again.");
    } finally {
      setSavingExt(false);
    }
  };

  const toggle = (label: string, hint: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label key={label} className="flex items-start gap-3 text-sm text-slate-800">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300" />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-slate-600">{hint}</span>
      </span>
    </label>
  );

  return (
    <div className="w-full space-y-6 px-4 py-6 sm:px-6">
      <HmsPageHeader
        eyebrow="Restaurant & bar settings"
        meaning="food"
        title="Room service"
        description="Guests order food and drinks from their room on their phone. Orders land in Orders, From rooms."
        actions={
          <Link href={`/hms-print/${slug}/room-cards`} target="_blank" rel="noopener" className={hmsButton.secondary}>
            <Printer className="h-4 w-4 text-slate-600" aria-hidden />
            Print hotel QR code
          </Link>
        }
      />

      {migrationMissing ? (
        <HmsWarning title="Not ready yet">Room service needs its database changes. Ask whoever runs the migrations to run the room service ones.</HmsWarning>
      ) : null}
      {!canConfigure ? <HmsWarning>Only a manager can change these settings.</HmsWarning> : null}

      <HmsCard id="room-service-main" icon={BedDouble} meaning="food" title="Ordering from rooms">
        <div className="space-y-5">
          {toggle("Let guests order from their room", "Checked-in guests only. Turn off to stop new orders at once.", s.enabled, (v) => set("enabled", v))}

          <HmsField id="rs-outlet" label="Outlet that takes the orders" hint="Its menu is what guests see, and its staff accept the orders.">
            <select id="rs-outlet" value={s.outletId ?? ""} disabled={disabled} onChange={(e) => set("outletId", e.target.value || null)} aria-describedby="rs-outlet-hint" className={cn(hmsInput, "max-w-sm")}>
              <option value="">Choose an outlet</option>
              {outlets
                .filter((o) => o.is_active || o.id === s.outletId)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                    {o.outlet_type === "room_service" ? " (room service)" : ""}
                  </option>
                ))}
            </select>
          </HmsField>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-800">Opening hours</legend>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input type="radio" name="rs-hours" checked={alwaysOpen} disabled={disabled} onChange={() => setAlwaysOpen(true)} className="h-4 w-4" />
                Open all day and night
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input type="radio" name="rs-hours" checked={!alwaysOpen} disabled={disabled} onChange={() => setAlwaysOpen(false)} className="h-4 w-4" />
                Set hours
              </label>
              {!alwaysOpen ? (
                <div className="flex flex-wrap items-end gap-3 pl-6">
                  <HmsField id="rs-open" label="From">
                    <input id="rs-open" type="time" value={open} disabled={disabled} onChange={(e) => setOpen(e.target.value)} className={cn(hmsInput, "w-36")} />
                  </HmsField>
                  <HmsField id="rs-close" label="To">
                    <input id="rs-close" type="time" value={close} disabled={disabled} onChange={(e) => setClose(e.target.value)} className={cn(hmsInput, "w-36")} />
                  </HmsField>
                  <p className="pb-2 text-sm text-slate-600">A closing time before the opening time runs past midnight.</p>
                </div>
              ) : null}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-800">How guests sign in</legend>
            <div className="space-y-2">
              {WAYS.map((w) => (
                <div key={w.key} className="space-y-2">
                  {toggle(w.label, w.hint, s.acceptWays.includes(w.key), (v) =>
                    set("acceptWays", v ? [...s.acceptWays, w.key] : s.acceptWays.filter((k) => k !== w.key)),
                  )}
                  {w.key === "qr" && s.acceptWays.includes("qr") ? (
                    <div className="pl-7">
                      {toggle(
                        "Also ask for the stay's PIN",
                        "The 4-digit PIN shown at check-in. Recommended: with one code for every room, the PIN stops someone ordering to another guest's room.",
                        s.askPin,
                        (v) => set("askPin", v),
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </fieldset>

          {toggle("Allow charge to room", "Offered only when the stay isn't cash only and the order keeps it under its credit limit. Posted to the bill at delivery.", s.allowRoomCharge, (v) => set("allowRoomCharge", v))}
          {toggle("Staff must accept each order", "Orders wait in From rooms until someone accepts them. Off: they go straight to the kitchen.", s.needsStaffAccept, (v) => set("needsStaffAccept", v))}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <HmsField id="rs-max" label={`Largest order (${currency})`} optional hint="Leave empty for no limit.">
              <input id="rs-max" type="number" inputMode="decimal" min={0} step="0.01" value={maxOrder} disabled={disabled} onChange={(e) => setMaxOrder(e.target.value)} aria-describedby="rs-max-hint" className={cn(hmsInput, "max-w-48")} />
            </HmsField>
            <HmsField id="rs-fee" label={`Delivery fee (${currency})`} optional hint="Added to every order from a room.">
              <input id="rs-fee" type="number" inputMode="decimal" min={0} step="0.01" value={fee} disabled={disabled} onChange={(e) => setFee(e.target.value)} aria-describedby="rs-fee-hint" className={cn(hmsInput, "max-w-48")} />
            </HmsField>
          </div>

          <HmsAlert message={error} />
          <button type="button" disabled={disabled} onClick={() => void save()} className={hmsButton.primary}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Save room service
          </button>
        </div>
      </HmsCard>

      <HmsCard
        id="room-service-extensions"
        icon={Phone}
        meaning="food"
        title="Room phone extensions"
        description={'"Call room" on an order shows this number. Leave a room empty when its extension is its room number.'}
      >
        {rooms.length === 0 ? (
          <p className="text-sm text-slate-600">No rooms set up yet.</p>
        ) : (
          <>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {rooms.map((r) => (
                <li key={r.id}>
                  <label htmlFor={`rs-ext-${r.id}`} className="mb-1 block text-sm font-medium text-slate-800">
                    Room {r.roomCode}
                  </label>
                  <input
                    id={`rs-ext-${r.id}`}
                    type="text"
                    inputMode="tel"
                    maxLength={12}
                    placeholder={r.roomCode}
                    value={ext[r.id] ?? ""}
                    disabled={savingExt || !canConfigure}
                    onChange={(e) => setExt((prev) => ({ ...prev, [r.id]: e.target.value }))}
                    className={hmsInput}
                  />
                </li>
              ))}
            </ul>
            <HmsAlert message={extError} />
            <button type="button" disabled={savingExt || !canConfigure || changedExt.length === 0} onClick={() => void saveExtensions()} className={cn(hmsButton.primary, "mt-4")}>
              {savingExt ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Save extensions
            </button>
          </>
        )}
      </HmsCard>
    </div>
  );
}
