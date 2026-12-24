"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { hmsButton, hmsInput } from "@/components/hms/hms-ui";
import type { HallClash, SessionInput } from "@/lib/hms/events/bookings";
import type { EventSession } from "@/lib/hms/events/load";
import type { Hall } from "@/lib/hms/events/spaces";
import { LAYOUTS, LAYOUT_LABEL, PRICE_KINDS, PRICE_KIND_LABEL, addDays, formatMoment, formatWhen, localParts, localToIso, nairaEvent, type Layout, type PriceKind } from "@/lib/hms/events/shared";
import { Field, NumberInput, numOrNull, postEvent, show } from "./kit";

/* The halls and times of a booking, checked against the calendar while they are typed. */

export type SessionRow = { key: string; id?: string; spaceId: string; title: string; date: string; start: string; end: string; layout: Layout; priceKind: PriceKind; setup: string; cleanup: string };
type Price = { ok: true; amount: number; note: string } | { ok: false; error: string };
type Suggestion = { id: string; name: string; capacity: number; free: boolean; fits: boolean; price: number | null; note: string | null };
export type SessionCheck = { clashes: HallClash[]; prices: Price[]; suggestions: Suggestion[] };

const newKey = () => Math.random().toString(36).slice(2);
export const firstRow = (halls: Hall[], p: { hallId?: string; date?: string } = {}): SessionRow => {
  const hall = halls.find((h) => h.id === p.hallId) ?? halls.find((h) => h.status === "active");
  return { key: "first", spaceId: hall?.id ?? "", title: "", date: p.date ?? "", start: "10:00", end: "18:00", layout: hall?.layouts[0]?.layout ?? "banquet", priceKind: "auto", setup: show(hall?.setupMinutes), cleanup: show(hall?.cleanupMinutes) };
};
export const rowsFrom = (sessions: EventSession[], timeZone: string): SessionRow[] =>
  sessions.map((s) => {
    const a = localParts(s.startsAt, timeZone);
    return { key: s.id, id: s.id, spaceId: s.spaceId, title: s.title, date: a.date, start: a.time, end: localParts(s.endsAt, timeZone).time, layout: s.layout, priceKind: s.priceKind, setup: show(s.setupMinutes), cleanup: show(s.cleanupMinutes) };
  });
export const rowsReady = (rows: SessionRow[]) => rows.every((r) => r.spaceId && r.date && r.start && r.end && r.start !== r.end);
/** An end time earlier than the start is on the next morning. */
export const toSessions = (rows: SessionRow[], timeZone: string): SessionInput[] =>
  rows.map((r) => ({
    ...(r.id ? { id: r.id } : {}), spaceId: r.spaceId, title: r.title, startsAt: localToIso(r.date, r.start, timeZone), endsAt: localToIso(r.end <= r.start ? addDays(r.date, 1) : r.date, r.end, timeZone),
    layout: r.layout, priceKind: r.priceKind, setupMinutes: numOrNull(r.setup) ?? undefined, cleanupMinutes: numOrNull(r.cleanup) ?? undefined,
  })) as SessionInput[];

export function SessionsEditor({ slug, halls, rows, onChange, timeZone, guests, eventId, onCheck, prices = true }: {
  slug: string; halls: Hall[]; rows: SessionRow[]; onChange: (rows: SessionRow[]) => void; timeZone: string; guests: number; eventId?: string; onCheck?: (c: SessionCheck | null) => void; prices?: boolean;
}) {
  const [found, setFound] = useState<{ question: string; check: SessionCheck | null; error: string } | null>(null);
  const question = useMemo(() => (rows.length && rowsReady(rows) ? JSON.stringify({ sessions: toSessions(rows, timeZone), guests, exceptEventId: eventId }) : ""), [rows, timeZone, guests, eventId]);

  useEffect(() => {
    if (!question) {
      onCheck?.(null);
      return;
    }
    let old = false;
    const wait = setTimeout(async () => {
      const a = await postEvent("/api/hotel/events", { slug, action: "check", ...JSON.parse(question) });
      if (old) return;
      const check = a.error ? null : (a as unknown as SessionCheck);
      setFound({ question, check, error: a.error ?? "" });
      onCheck?.(check);
    }, 400);
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [question, slug, onCheck]);

  const fresh = found && found.question === question ? found : null;
  const check = fresh?.check ?? null;
  const set = (key: string, patch: Partial<SessionRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const pickHall = (key: string, id: string) => {
    const h = halls.find((x) => x.id === id);
    const row = rows.find((r) => r.key === key)!;
    set(key, { spaceId: id, setup: show(h?.setupMinutes), cleanup: show(h?.cleanupMinutes), layout: h?.layouts.some((l) => l.layout === row.layout) ? row.layout : h?.layouts[0]?.layout ?? row.layout });
  };

  return (
    <div className="space-y-3">
      {rows.map((r, i) => {
        const hall = halls.find((h) => h.id === r.spaceId);
        const holds = hall?.layouts.find((l) => l.layout === r.layout)?.capacity ?? null;
        const price = check?.prices[i];
        const id = `s-${r.key}`;
        return (
          <fieldset key={r.key} className="rounded-xl border border-slate-200 p-3">
            <legend className="px-1 text-sm font-semibold text-slate-800">{rows.length > 1 ? `Hall and time ${i + 1}` : "Hall and time"}</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field id={`${id}-hall`} label="Hall">
                <select id={`${id}-hall`} required value={r.spaceId} onChange={(e) => pickHall(r.key, e.target.value)} className={hmsInput}>
                  <option value="">Choose</option>
                  {halls.filter((h) => h.status === "active" || h.id === r.spaceId).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </Field>
              <Field id={`${id}-date`} label="Date"><input id={`${id}-date`} type="date" required value={r.date} onChange={(e) => set(r.key, { date: e.target.value })} className={hmsInput} /></Field>
              <Field id={`${id}-start`} label="Starts"><input id={`${id}-start`} type="time" required value={r.start} onChange={(e) => set(r.key, { start: e.target.value })} className={hmsInput} /></Field>
              <Field id={`${id}-end`} label="Ends" hint={r.end && r.start && r.end < r.start ? "The next morning" : undefined}><input id={`${id}-end`} type="time" required value={r.end} onChange={(e) => set(r.key, { end: e.target.value })} className={hmsInput} /></Field>
              <Field id={`${id}-layout`} label="Layout" hint={holds ? `Holds ${holds.toLocaleString("en-NG")}` : hall?.layouts.length ? "Not set up for this hall" : undefined}>
                <select id={`${id}-layout`} value={r.layout} onChange={(e) => set(r.key, { layout: e.target.value as Layout })} className={hmsInput}>{LAYOUTS.map((l) => <option key={l} value={l}>{LAYOUT_LABEL[l]}</option>)}</select>
              </Field>
              <Field id={`${id}-kind`} label="Price"><select id={`${id}-kind`} value={r.priceKind} onChange={(e) => set(r.key, { priceKind: e.target.value as PriceKind })} className={hmsInput}>{PRICE_KINDS.map((k) => <option key={k} value={k}>{PRICE_KIND_LABEL[k]}</option>)}</select></Field>
              <Field id={`${id}-setup`} label="Setup (minutes)"><NumberInput id={`${id}-setup`} decimals={false} value={r.setup} onChange={(v) => set(r.key, { setup: v })} /></Field>
              <Field id={`${id}-clean`} label="Clean-up (minutes)"><NumberInput id={`${id}-clean`} decimals={false} value={r.cleanup} onChange={(v) => set(r.key, { cleanup: v })} /></Field>
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div className="min-w-48 flex-1"><Field id={`${id}-title`} label="What happens" optional><input id={`${id}-title`} maxLength={120} placeholder="Reception, day 2, breakout" value={r.title} onChange={(e) => set(r.key, { title: e.target.value })} className={hmsInput} /></Field></div>
              {rows.length > 1 || eventId ? <button type="button" className={hmsButton.danger} aria-label={`Remove hall and time ${i + 1}`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))}><Trash2 className="h-4 w-4" aria-hidden />Remove</button> : null}
            </div>
            {holds && guests > holds ? <p className="mt-2 text-sm font-medium text-red-700">{guests.toLocaleString("en-NG")} guests won&apos;t fit. This layout holds {holds.toLocaleString("en-NG")}.</p> : null}
            {prices && price ? <p className={`mt-2 text-sm ${price.ok ? "text-slate-700" : "text-red-700"}`}>{price.ok ? <><strong className="tabular-nums">{nairaEvent(price.amount)}</strong> · {price.note}</> : price.error}</p> : null}
          </fieldset>
        );
      })}
      <button type="button" className={hmsButton.small} onClick={() => { const last = rows[rows.length - 1]; onChange([...rows, last ? { ...last, key: newKey(), id: undefined, title: "", date: last.date ? addDays(last.date, 1) : "" } : firstRow(halls)]); }}><Plus className="h-4 w-4" aria-hidden />{rows.length ? "Add another hall or day" : "Add a hall and time"}</button>

      <div aria-live="polite">
        {question && !fresh ? <p className="text-sm text-slate-600">Checking the calendar…</p> : null}
        {fresh?.error ? <p className="text-sm font-medium text-red-700">{fresh.error}</p> : null}
        {check?.clashes.length ? (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p className="font-semibold">That time is taken</p>
            <ul className="mt-1 list-disc pl-5">
              {check.clashes.map((c, i) => <li key={i}>{c.hallName}: {c.code} {c.title} {c.state === "held" ? `holds it${c.holdExpiresAt ? ` until ${formatMoment(c.holdExpiresAt, timeZone)}` : ""}` : "is confirmed"}, {formatWhen(c.from, c.until, timeZone)} with setup and clean-up.</li>)}
            </ul>
            {check.suggestions.some((s) => s.free && s.fits) ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span>Free at that time:</span>
                {check.suggestions.filter((s) => s.free && s.fits).slice(0, 4).map((s) => <button key={s.id} type="button" className={hmsButton.small} onClick={() => rows[0] && pickHall(rows[0].key, s.id)}>{s.name}{s.price != null ? `, ${nairaEvent(s.price)}` : ""}</button>)}
              </div>
            ) : null}
          </div>
        ) : check ? (
          <p className="text-sm font-medium text-emerald-800">Free at that time.</p>
        ) : null}
      </div>
    </div>
  );
}
