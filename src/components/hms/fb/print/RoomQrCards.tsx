"use client";

import { useState } from "react";
import { QrCode } from "@/components/hms/pwa/QrCode";

type Card = { roomCode: string; url: string };
type Size = "a6" | "tent";
type Kind = "hotel" | "rooms";

/** What the guest reads under the QR, and the room heading (none on the hotel-wide card). */
type Face = { key: string; heading: string | null; url: string; label: string; after: string };

function CardFace({ hotelName, face, qrSize }: { hotelName: string; face: Face; qrSize: number }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-[4mm] p-[6mm] text-center text-black">
      <p className="text-[11pt] font-semibold uppercase tracking-[0.18em]">{hotelName}</p>
      {face.heading ? <p className="text-[26pt] font-bold leading-none">{face.heading}</p> : null}
      <QrCode value={face.url} size={qrSize} label={face.label} />
      <p className="text-[15pt] font-semibold">Scan to order food and drinks</p>
      <p className="text-[9pt] leading-snug text-slate-700">{face.after}</p>
    </div>
  );
}

/**
 * "Scan to order" cards (room service plan, RS-8). One card for the whole hotel: the guest types
 * their room number, surname and the PIN from their key-card sleeve. Or one card per room: the
 * card knows the room, so the guest types only their surname. Either as A6 cards, four to an A4
 * sheet, or a table tent, one per A4 sheet folded across the middle. Reprinting never changes a
 * room's card; the secret behind it changes on its own at each checkout.
 */
export function RoomQrCards({
  hotelName,
  cards,
  hotelUrl,
  pinWayOn,
  onHotelSite,
}: {
  hotelName: string;
  cards: Card[];
  /** The ordering page with no room in it: it asks for room number, surname and PIN. */
  hotelUrl: string;
  /** The hotel-wide card needs "Room number, surname and PIN" switched on in the settings. */
  pinWayOn: boolean;
  onHotelSite: boolean;
}) {
  const [kind, setKind] = useState<Kind>("hotel");
  const [size, setSize] = useState<Size>("a6");
  const [only, setOnly] = useState("");

  const faces: Face[] =
    kind === "hotel"
      ? // Four of the same card fill an A4 sheet of A6 cards; a tent is one.
        Array.from({ length: size === "a6" ? 4 : 1 }, (_, i) => ({
          key: `hotel-${i}`,
          heading: null,
          url: hotelUrl,
          label: "QR code to order food and drinks to your room",
          after: "Then type your room number, your surname and the PIN on your key-card sleeve.",
        }))
      : (only ? cards.filter((c) => c.roomCode === only) : cards).map((c) => ({
          key: c.roomCode,
          heading: `Room ${c.roomCode}`,
          url: c.url,
          label: `QR code to order to room ${c.roomCode}`,
          after: "Then type the surname on your booking. Charged to your room or paid on delivery.",
        }));

  const choice = (pressed: boolean) =>
    `min-h-10 rounded-lg border px-3 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${pressed ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white"}`;

  return (
    <div className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0">
      <style>{`
        @page { size: A4 portrait; margin: 0; }
        @media print { html, body { background: #fff !important; } }
      `}</style>
      <div className="mx-auto mb-6 max-w-[210mm] space-y-3 px-4 text-sm text-slate-800 print:hidden">
        <h1 className="font-heading text-xl font-bold text-slate-900">Room QR cards</h1>
        {!onHotelSite ? (
          <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
            The hotel website has no address yet, so these cards point at this app&rsquo;s address. Set up the website first if the cards are going into rooms.
          </p>
        ) : null}
        {kind === "hotel" && !pinWayOn ? (
          <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
            Guests can&rsquo;t use this card yet: switch on &ldquo;Room number, surname and PIN&rdquo; under Room service settings, How guests sign in.
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <fieldset>
            <legend className="mb-1 font-medium">Which card</legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["hotel", "One card for all rooms"],
                  ["rooms", "A card per room"],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)} className={choice(kind === key)}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 font-medium">Size</legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["a6", "A6 cards, 4 per sheet"],
                  ["tent", "Table tent, 1 per sheet"],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={size === key} onClick={() => setSize(key)} className={choice(size === key)}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          {kind === "rooms" ? (
            <label className="flex flex-col gap-1">
              <span className="font-medium">Rooms</span>
              <select value={only} onChange={(e) => setOnly(e.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3">
                <option value="">All {cards.length} rooms</option>
                {cards.map((c) => (
                  <option key={c.roomCode} value={c.roomCode}>
                    Room {c.roomCode}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <button type="button" onClick={() => window.print()} className="min-h-10 rounded-lg bg-slate-900 px-4 font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            Print
          </button>
        </div>
        <p className="text-slate-600">
          {kind === "hotel"
            ? "The same card goes in every room. The guest signs in with their room number, surname and the PIN given at check-in."
            : "Each card only works for its own room, so the guest types just their surname."}
        </p>
      </div>

      {faces.length === 0 ? (
        <p className="text-center text-slate-700">No rooms set up yet.</p>
      ) : size === "a6" ? (
        Array.from({ length: Math.ceil(faces.length / 4) }, (_, page) => (
          <div key={page} className="mx-auto mb-6 grid h-[297mm] w-[210mm] grid-cols-2 grid-rows-2 bg-white shadow print:mb-0 print:shadow-none" style={{ breakAfter: "page" }}>
            {faces.slice(page * 4, page * 4 + 4).map((face) => (
              <div key={face.key} className="h-[148.5mm] w-[105mm] border border-dashed border-slate-300">
                <CardFace hotelName={hotelName} face={face} qrSize={190} />
              </div>
            ))}
          </div>
        ))
      ) : (
        faces.map((face) => (
          <div key={face.key} className="mx-auto mb-6 flex h-[297mm] w-[210mm] flex-col bg-white shadow print:mb-0 print:shadow-none" style={{ breakAfter: "page" }}>
            {/* The back half is printed upside down so both faces read the right way up once folded. */}
            <div className="h-[148.5mm] rotate-180 border-b border-dashed border-slate-300">
              <CardFace hotelName={hotelName} face={face} qrSize={230} />
            </div>
            <div className="h-[148.5mm]">
              <CardFace hotelName={hotelName} face={face} qrSize={230} />
            </div>
          </div>
        ))
      )}
    </div>
  );
}
