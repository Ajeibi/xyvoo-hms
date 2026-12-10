"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CloudOff, Send, Trash2 } from "lucide-react";
import { HmsEmptyState, hmsButton } from "@/components/hms/hms-ui";
import { ATTENTION_AREA_LABEL, ATTENTION_REASON_LABEL, attentionActionLabel, attentionAreaForKind, isPickItem } from "@/lib/hms/attention-rules";
import type { AttentionItem } from "@/lib/hms/attention";
import { toastError, toastSuccess } from "@/lib/app-toast";

type Row = AttentionItem & { can: { resolve: boolean; discard: boolean; approve: boolean } };

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

/** Field names a person would not recognise, kept out of "What was done". */
const HIDDEN = new Set(["slug", "clientRef", "offlineAt", "clockSkewMs", "deviceId", "baseVersion", "sentTo", "approvalId", "orderedAt", "offlinePin", "actingAs", "updatedAt", "action"]);

function label(key: string) {
  return key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function show(value: unknown): string {
  if (value == null || value === "") return "—";
  if (Array.isArray(value)) {
    return value
      .map((v) => (v && typeof v === "object" ? Object.entries(v).filter(([, x]) => x != null && x !== "").map(([k, x]) => `${label(k)}: ${String(x)}`).join(", ") : String(v)))
      .join(" · ");
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function WhatWasDone({ kind, payload }: { kind: string; payload: Record<string, unknown> | undefined }) {
  const rows = Object.entries(payload ?? {}).filter(([k, v]) => !HIDDEN.has(k) && v != null && v !== "" && !(Array.isArray(v) && !v.length));
  return (
    <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
      <div className="contents">
        <dt className="text-slate-500">Action</dt>
        <dd className="font-medium text-slate-900">{attentionActionLabel(kind)}</dd>
      </div>
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-slate-500">{label(k)}</dt>
          <dd className="break-words text-slate-900">{show(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The record as it is now, beside the offline change (settings and staff record clashes, OF-9). */
function Fields({ values }: { values: Record<string, unknown> }) {
  // The fields the offline change touched, empty ones too: "—" is what the later change left there.
  const rows = Object.entries(values).filter(([k]) => !HIDDEN.has(k));
  return (
    <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-amber-800">{label(k)}</dt>
          <dd className="break-words text-amber-950">{show(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function NeedsAttentionClient({ slug, initialItems, ready }: { slug: string; initialItems: Row[]; ready: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const open = initialItems.filter((i) => i.status === "open");
  const closed = initialItems.filter((i) => i.status !== "open");

  async function close(item: Row, action: "resolve" | "discard") {
    if (action === "discard" && !window.confirm("Discard this change? It will not be saved.")) return;
    setBusy(item.id);
    try {
      const res = await fetch(`/api/hotel/attention/${item.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return toastError("Couldn't update it", data.error ?? "Try again.");
      toastSuccess(action === "discard" ? "Discarded" : "Marked as sorted");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  /** Sends the held action again to its own route; the server lifts the age limit once and closes the item. */
  async function approve(item: Row) {
    if (!item.endpoint) return;
    setBusy(item.id);
    try {
      const payload = (item.detail.payload ?? {}) as Record<string, unknown>;
      const method = typeof item.detail.method === "string" ? item.detail.method : "POST";
      const res = await fetch(item.endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, slug, clientRef: item.client_ref, approvalId: item.id }),
      }).catch(() => null);
      if (!res) return toastError("No connection", "Approve it again when you are back online.");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return toastError("Couldn't save it", data.error ?? "Try again.");
      toastSuccess(isPickItem(item) ? "The offline change is saved" : "Approved and saved", data.message ?? undefined);
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  if (!ready) {
    return (
      <HmsEmptyState
        icon={CloudOff}
        title="Not switched on yet"
        description="The Needs attention list needs a database update (migration 20270111100000). Ask your XYVOO contact to run it."
      />
    );
  }

  return (
    <div className="space-y-6">
      {open.length === 0 ? (
        <HmsEmptyState icon={CheckCircle2} meaning="care" title="Nothing needs attention" description="Every change made without a connection was saved as it was made." />
      ) : (
        <ul className="space-y-3" aria-label="Open items">
          {open.map((item) => (
            <li key={item.id} className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm" data-testid="attention-item">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">{ATTENTION_REASON_LABEL[item.reason]}</span>
                <span className="text-slate-600">{ATTENTION_AREA_LABEL[attentionAreaForKind(item.kind)]}</span>
                {item.escalated_at ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">Passed to managers</span> : null}
              </div>
              <p className="mt-2 text-sm font-medium text-slate-900">{item.message}</p>
              <p className="mt-1 text-xs text-slate-600">
                {item.created_by_name ?? "Someone"} · made {when(item.offline_at)} · reached the hotel {when(item.created_at)}
                {item.device_id ? ` · device ${item.device_id.slice(0, 8)}` : ""}
              </p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <section className="rounded-xl bg-slate-50 p-3">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">What was done offline</h3>
                  <WhatWasDone kind={item.kind} payload={item.detail.payload as Record<string, unknown> | undefined} />
                </section>
                {item.detail.current && typeof item.detail.current === "object" ? (
                  <section className="rounded-xl bg-amber-50 p-3" data-testid="attention-current">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-800">As it is now (the later change)</h3>
                    <Fields values={item.detail.current as Record<string, unknown>} />
                  </section>
                ) : (
                  <section className="rounded-xl bg-amber-50 p-3">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-800">What the hotel found</h3>
                    <p className="text-sm text-amber-950">{item.message}</p>
                  </section>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {item.can.approve ? (
                  <button type="button" disabled={busy === item.id} onClick={() => void approve(item)} className={hmsButton.primary}>
                    <Send className="h-4 w-4" aria-hidden /> {isPickItem(item) ? "Use the offline change" : "Approve and save"}
                  </button>
                ) : null}
                {item.can.resolve ? (
                  <button type="button" disabled={busy === item.id} onClick={() => void close(item, "resolve")} className={hmsButton.secondary}>
                    <CheckCircle2 className="h-4 w-4" aria-hidden />
                    {isPickItem(item) ? "Keep the current one" : item.reason === "needs_attention" ? "Accept as saved" : "Sorted by hand"}
                  </button>
                ) : null}
                {item.can.discard ? (
                  <button type="button" disabled={busy === item.id} onClick={() => void close(item, "discard")} className={hmsButton.danger}>
                    <Trash2 className="h-4 w-4" aria-hidden /> Discard
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {closed.length ? (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-700">Sorted in the last week</h2>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white text-sm">
            {closed.map((item) => (
              <li key={item.id} className="px-4 py-2.5">
                <p className="text-slate-900">{item.message}</p>
                <p className="text-xs text-slate-600">
                  {item.resolution ?? item.status} · {item.resolved_by_name ?? "—"} · {when(item.resolved_at)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
