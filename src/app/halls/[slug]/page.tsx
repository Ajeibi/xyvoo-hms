import { notFound } from "next/navigation";
import { LAYOUT_LABEL, nairaEvent } from "@/lib/hms/events/shared";
import { loadHallsPage } from "./_lib";
import { EnquiryForm } from "./EnquiryForm";

/** The hotel's halls on its own website, with an enquiry form that lands in the hotel's bookings. */
export default async function HallsPage({ params }: { params: Promise<{ slug: string }> }) {
  const hotel = await loadHallsPage((await params).slug);
  if (!hotel) notFound();
  return (
    <main className="mx-auto max-w-5xl px-5 pb-20 pt-10">
      <header className="mb-10 flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {hotel.logoUrl ? <img src={hotel.logoUrl} alt="" className="h-14 w-14 object-contain" /> : null}
        <div><p className="text-sm text-[var(--ro-muted)]">{hotel.name}</p><h1 className="text-3xl font-semibold">Halls and events</h1></div>
      </header>
      <div className="space-y-12">
        {hotel.halls.map((h) => (
          <section key={h.id} aria-labelledby={`hall-${h.id}`} className="grid gap-6 border-t border-[var(--ro-line)] pt-8 md:grid-cols-2">
            {h.photos.length ? (
              <div className="grid grid-cols-2 gap-2">{h.photos.slice(0, 5).map((src, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={src} src={src} alt={`${h.name}, photo ${i + 1}`} loading={i ? "lazy" : "eager"} className={`w-full rounded-lg object-cover ${i ? "aspect-square" : "col-span-2 aspect-[16/10]"}`} />
              ))}</div>
            ) : null}
            <div>
              <h2 id={`hall-${h.id}`} className="text-2xl font-semibold">{h.name}</h2>
              {h.description ? <p className="mt-2 whitespace-pre-line text-[var(--ro-muted)]">{h.description}</p> : null}
              {h.layouts.length ? <ul className="mt-4 divide-y divide-[var(--ro-line)] border-y border-[var(--ro-line)]">{h.layouts.map((l) => <li key={l.layout} className="flex justify-between py-2"><span>{LAYOUT_LABEL[l.layout]}</span><span>up to {l.capacity.toLocaleString("en-NG")} guests</span></li>)}</ul> : null}
              {h.from ? <p className="mt-4 font-medium">From {nairaEvent(h.from.price)} per {h.from.per}</p> : null}
            </div>
          </section>
        ))}
      </div>
      <section id="ask" aria-labelledby="ask-title" className="mt-14 border-t border-[var(--ro-line)] pt-8">
        <h2 id="ask-title" className="text-2xl font-semibold">Ask for a quote</h2>
        <p className="mb-6 mt-1 text-[var(--ro-muted)]">Tell us about your event. The hotel will call you. This does not book the date yet.</p>
        <EnquiryForm halls={hotel.halls.map((h) => ({ id: h.id, name: h.name }))} />
      </section>
    </main>
  );
}
