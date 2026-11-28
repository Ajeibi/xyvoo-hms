"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Pause, Pencil, Play, Plus, Store, Trash2 } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { OUTLET_TEMPLATES, templateLabel, type OutletBooksMode, type OutletBuyingMode, type OutletTemplate } from "@/lib/hms/outlet-keys";
import type { OutletRow } from "@/lib/hms/outlets";

export type OutletListItem = OutletRow & { logins: number };

type Draft = { name: string; template: OutletTemplate; buyingMode: OutletBuyingMode; booksMode: OutletBooksMode; receiptHeader: string; receiptFooter: string };

const EMPTY: Draft = { name: "", template: "retail", buyingMode: "own", booksMode: "hotel", receiptHeader: "", receiptFooter: "" };

const BUYING: { key: OutletBuyingMode; label: string; hint: string }[] = [
  { key: "own", label: "Its own suppliers", hint: "The head of the point of sale records their own suppliers and deliveries." },
  { key: "hotel", label: "Hotel purchasing", hint: "The hotel's purchasing team buys for it. Deliveries go straight onto its shelves, not the hotel store." },
];

const BOOKS: { key: OutletBooksMode; label: string; hint: string }[] = [
  { key: "hotel", label: "Hotel books", hint: "Its sales, stock and costs go into the hotel's accounts, on a line of their own." },
  { key: "separate", label: "Separate books", hint: "It keeps its own small set of accounts, like a business of its own. Hotel revenue is not touched." },
];

function Choice<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { key: T; label: string; hint: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
      {options.map((o) => (
        <label
          key={o.key}
          className={`flex cursor-pointer gap-2 rounded-xl border p-3 text-sm ${value === o.key ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}
        >
          <input type="radio" name={name} className="mt-1" checked={value === o.key} onChange={() => onChange(o.key)} />
          <span>
            <span className="block font-semibold text-slate-900">{o.label}</span>
            <span className="block text-slate-600">{o.hint}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Settings > Points of sale: create, edit, pause and (while unused) delete the hotel's own points of sale. */
export function OutletsSettings({ slug, initialOutlets, available }: { slug: string; initialOutlets: OutletListItem[]; available: boolean }) {
  const [outlets, setOutlets] = useState(initialOutlets);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const call = async (method: string, body?: unknown, query = "") => {
    const res = await fetch(`/api/hotel/outlets${query}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; outlet?: OutletListItem };
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("create");
    setError("");
    try {
      const data = await call("POST", { slug, ...draft });
      setOutlets((list) => [...list, data.outlet!].sort((a, b) => a.name.localeCompare(b.name)));
      setDraft(EMPTY);
      toastSuccess(`${data.outlet!.name} created`, "Add its head from Staff & Access in Settings.");
    } catch (err) {
      setError((err as Error).message);
      toastError("Could not create", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>, done: string) => {
    setBusy(id);
    try {
      const data = await call("PATCH", { slug, id, ...body });
      setOutlets((list) => list.map((o) => (o.id === id ? data.outlet! : o)));
      setEditing(null);
      toastSuccess(done);
    } catch (err) {
      toastError("Could not save", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (o: OutletListItem) => {
    if (!window.confirm(`Delete ${o.name}? This cannot be undone.`)) return;
    setBusy(o.id);
    try {
      await call("DELETE", undefined, `?slug=${encodeURIComponent(slug)}&id=${o.id}`);
      setOutlets((list) => list.filter((x) => x.id !== o.id));
      toastSuccess(`${o.name} deleted`);
    } catch (err) {
      toastError("Could not delete", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!available) {
    return <HmsAlert message="Points of sale aren't switched on for this hotel yet. The database update (20261229100000_hms_outlets) hasn't been run." />;
  }

  return (
    <div className="space-y-6">
      <HmsCard title="Your points of sale" description="Each one works as a department of its own, with its own head, staff, stock and sales." icon={Store} meaning="stock">
        {outlets.length === 0 ? (
          <p className="text-sm text-slate-600">None yet. Add a book shop, kiosk, cyber cafe or pool bar below.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {outlets.map((o) => (
              <li key={o.id} className="py-3">
                {editing === o.id ? (
                  <div className="space-y-3">
                    <HmsField id={`name-${o.id}`} label="Name">
                      <input id={`name-${o.id}`} className={hmsInput} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                    </HmsField>
                    {o.template !== "fnb" ? (
                      <>
                        <p className="text-sm font-medium text-slate-800">Who buys its stock</p>
                        <Choice name={`buy-${o.id}`} value={edit.buyingMode} options={BUYING} onChange={(v) => setEdit({ ...edit, buyingMode: v })} />
                      </>
                    ) : null}
                    <p className="text-sm font-medium text-slate-800">Whose books the money goes to</p>
                    <Choice name={`books-${o.id}`} value={edit.booksMode} options={BOOKS} onChange={(v) => setEdit({ ...edit, booksMode: v })} />
                    {edit.booksMode !== o.booksMode ? <p className="text-sm text-amber-800">This takes effect from the next business day. What is already posted stays where it is.</p> : null}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <HmsField id={`head-${o.id}`} label="Receipt top line" optional>
                        <input id={`head-${o.id}`} className={hmsInput} value={edit.receiptHeader} onChange={(e) => setEdit({ ...edit, receiptHeader: e.target.value })} />
                      </HmsField>
                      <HmsField id={`foot-${o.id}`} label="Receipt bottom line" optional>
                        <input id={`foot-${o.id}`} className={hmsInput} value={edit.receiptFooter} onChange={(e) => setEdit({ ...edit, receiptFooter: e.target.value })} />
                      </HmsField>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={hmsButton.primary} disabled={busy === o.id} onClick={() => patch(o.id, { action: "update", ...edit }, "Saved")}>
                        {busy === o.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Save
                      </button>
                      <button type="button" className={hmsButton.secondary} onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                        <Link href={`/hms/${slug}/outlets/${o.id}`} className="hover:underline">
                          {o.name}
                        </Link>
                        <HmsPill tone="blue">{templateLabel(o.template)}</HmsPill>
                        {o.status === "paused" ? <HmsPill tone="amber">Paused</HmsPill> : null}
                      </p>
                      <p className="text-xs text-slate-600">
                        {o.template !== "fnb" ? `${o.buyingMode === "own" ? "Own suppliers" : "Hotel purchasing"} · ` : ""}
                        {o.booksMode === "hotel" ? "Hotel books" : "Separate books"}
                        {o.booksModeFrom ? ` from ${o.booksModeFrom}` : ""} · {o.logins} {o.logins === 1 ? "login" : "logins"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={hmsButton.small}
                        onClick={() => {
                          setEditing(o.id);
                          setEdit({ name: o.name, template: o.template, buyingMode: o.buyingMode, booksMode: o.booksMode, receiptHeader: o.receiptHeader ?? "", receiptFooter: o.receiptFooter ?? "" });
                        }}
                      >
                        <Pencil className="h-4 w-4" aria-hidden /> Edit
                      </button>
                      {o.status === "active" ? (
                        <button type="button" className={hmsButton.small} disabled={busy === o.id} onClick={() => patch(o.id, { action: "pause" }, `${o.name} paused`)}>
                          <Pause className="h-4 w-4" aria-hidden /> Pause
                        </button>
                      ) : (
                        <button type="button" className={hmsButton.small} disabled={busy === o.id} onClick={() => patch(o.id, { action: "resume" }, `${o.name} switched back on`)}>
                          <Play className="h-4 w-4" aria-hidden /> Switch on
                        </button>
                      )}
                      {o.logins === 0 ? (
                        <button type="button" className={hmsButton.danger} disabled={busy === o.id} onClick={() => remove(o)}>
                          <Trash2 className="h-4 w-4" aria-hidden /> Delete
                        </button>
                      ) : null}
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </HmsCard>

      <HmsCard title="Add a point of sale" description="Pick what kind it is. The kind can't be changed later, because its records depend on it." icon={Plus} meaning="stock">
        <form onSubmit={create} className="space-y-4">
          <HmsField id="outlet-name" label="Name" hint="What staff and guests call it, e.g. Book shop or Pool bar.">
            <input id="outlet-name" className={hmsInput} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required minLength={2} maxLength={60} />
          </HmsField>
          <div>
            <p className="mb-2 text-sm font-medium text-slate-800">What kind</p>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3" role="radiogroup">
              {OUTLET_TEMPLATES.map((t) => (
                <label
                  key={t.key}
                  className={`flex cursor-pointer gap-2 rounded-xl border p-3 text-sm ${draft.template === t.key ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}
                >
                  <input type="radio" name="template" className="mt-1" checked={draft.template === t.key} onChange={() => setDraft({ ...draft, template: t.key })} />
                  <span>
                    <span className="block font-semibold text-slate-900">{t.label}</span>
                    <span className="block text-xs text-slate-500">{t.examples}</span>
                    <span className="mt-1 block text-slate-600">{t.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          {draft.template !== "fnb" ? (
            <div>
              <p className="mb-2 text-sm font-medium text-slate-800">Who buys its stock</p>
              <Choice name="buying" value={draft.buyingMode} options={BUYING} onChange={(v) => setDraft({ ...draft, buyingMode: v })} />
            </div>
          ) : null}
          <div>
            <p className="mb-2 text-sm font-medium text-slate-800">Whose books the money goes to</p>
            <Choice name="books" value={draft.booksMode} options={BOOKS} onChange={(v) => setDraft({ ...draft, booksMode: v })} />
          </div>
          {error ? <HmsAlert message={error} /> : null}
          <button type="submit" className={hmsButton.primary} disabled={busy === "create"}>
            {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />} Create point of sale
          </button>
        </form>
      </HmsCard>
    </div>
  );
}
