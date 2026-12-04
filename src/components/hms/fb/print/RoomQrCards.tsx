"use client";

import { useState } from "react";
import { QrCode } from "@/components/hms/pwa/QrCode";

type Size = "a6" | "tent" | "poster";

function CardFace({ hotelName, url, qrSize, askPin, big }: { hotelName: string; url: string; qrSize: number; askPin: boolean; big?: boolean }) {
  return (
    <div className={`flex h-full w-full flex-col items-center justify-center text-center text-black ${big ? "gap-[10mm] p-[16mm]" : "gap-[4mm] p-[6mm]"}`}>
      <p className={`${big ? "text-[22pt]" : "text-[11pt]"} font-semibold uppercase tracking-[0.18em]`}>{hotelName}</p>
      <QrCode value={url} size={qrSize} label="QR code to order food and drinks to your room" />
      <p className={`${big ? "text-[32pt]" : "text-[15pt]"} font-semibold leading-tight`}>Scan to order food and drinks to your room</p>
      <p className={`${big ? "text-[16pt]" : "text-[9pt]"} leading-snug text-slate-700`}>
        {askPin
          ? "Then type your room number, your surname and the PIN you were given at check-in."
          : "Then type your room number and your surname."}{" "}
        Charged to your room or paid on delivery.
      </p>
    </div>
  );
}

/**
 * The hotel's one "Scan to order" QR (room service plan, RS-8): the same code goes in every room
 * and opens the hotel's ordering page, where the guest types their room number and surname (and
 * the stay's PIN while the hotel asks for it). Printed as A6 cards (four to an A4 sheet), a table
 * tent (one A4 sheet folded across the middle) or an A4 poster.
 */
export function RoomQrCards({
  hotelName,
  hotelUrl,
  askPin,
  roomSignInOn,
  onHotelSite,
}: {
  hotelName: string;
  /** The hotel's ordering page. */
  hotelUrl: string;
  askPin: boolean;
  /** "Hotel QR card" is switched on under Room service settings, How guests sign in. */
  roomSignInOn: boolean;
  onHotelSite: boolean;
}) {
  const [size, setSize] = useState<Size>("a6");

  const choice = (pressed: boolean) =>
    `min-h-10 rounded-lg border px-3 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${pressed ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white"}`;

  const sheet = "mx-auto mb-6 h-[297mm] w-[210mm] bg-white shadow print:mb-0 print:shadow-none";

  return (
    <div className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0">
      <style>{`
        @page { size: A4 portrait; margin: 0; }
        @media print { html, body { background: #fff !important; } }
      `}</style>
      <div className="mx-auto mb-6 max-w-[210mm] space-y-3 px-4 text-sm text-slate-800 print:hidden">
        <h1 className="font-heading text-xl font-bold text-slate-900">Room service QR code</h1>
        {!onHotelSite ? (
          <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
            The hotel website has no address yet, so this code points at this app&rsquo;s address. Set up the website first if the cards are going into rooms.
          </p>
        ) : null}
        {!roomSignInOn ? (
          <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
            Guests can&rsquo;t use this code yet: switch on &ldquo;Hotel QR card&rdquo; under Room service settings, How guests sign in.
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <fieldset>
            <legend className="mb-1 font-medium">Print as</legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["a6", "A6 cards, 4 per sheet"],
                  ["tent", "Table tent, 1 per sheet"],
                  ["poster", "A4 poster"],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={size === key} onClick={() => setSize(key)} className={choice(size === key)}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <button type="button" onClick={() => window.print()} className="min-h-10 rounded-lg bg-slate-900 px-4 font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            Print
          </button>
        </div>
        <p className="text-slate-600">
          One code for the whole hotel: put the same card in every room. Print as many as you need; reprinting never changes the code.
        </p>
        <p className="break-all text-slate-600">
          It opens <span className="font-mono text-slate-800">{hotelUrl}</span>
        </p>
      </div>

      {size === "a6" ? (
        <div className={`${sheet} grid grid-cols-2 grid-rows-2`}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[148.5mm] w-[105mm] border border-dashed border-slate-300">
              <CardFace hotelName={hotelName} url={hotelUrl} qrSize={190} askPin={askPin} />
            </div>
          ))}
        </div>
      ) : size === "tent" ? (
        <div className={`${sheet} flex flex-col`}>
          {/* The back half is printed upside down so both faces read the right way up once folded. */}
          <div className="h-[148.5mm] rotate-180 border-b border-dashed border-slate-300">
            <CardFace hotelName={hotelName} url={hotelUrl} qrSize={230} askPin={askPin} />
          </div>
          <div className="h-[148.5mm]">
            <CardFace hotelName={hotelName} url={hotelUrl} qrSize={230} askPin={askPin} />
          </div>
        </div>
      ) : (
        <div className={sheet}>
          <CardFace hotelName={hotelName} url={hotelUrl} qrSize={480} askPin={askPin} big />
        </div>
      )}
    </div>
  );
}
