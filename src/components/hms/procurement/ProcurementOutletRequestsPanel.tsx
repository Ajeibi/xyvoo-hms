"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Store } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import type { ProcurementOutletRequest } from "@/lib/hms/outlet-hotel-purchasing";

type Vendor = { id: string; name: string };
type Draft = { requestId: string; vendorId: string; expected: string; notes: string; lines: Record<string, { qty: string; cost: string }> };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Requests from points of sale the hotel buys for (outlets plan, Phase 6). Purchasing turns one into a purchase order
 * marked "deliver to <outlet>" (it then goes through the usual approval and receiving), or declines it with a reason.
 */
export function ProcurementOutletRequestsPanel({ slug, requests, vendors, currency }: { slug: string; requests: ProcurementOutletRequest[]; vendors: Vendor[]; currency: string }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [declining, setDeclining] = useState<{ requestId: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/hotel/procurement/outlet-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data as { poId?: string; poNumber?: string };
  };

  const start = (r: ProcurementOutletRequest) => {
    setError("");
    setDeclining(null);
    setDraft({
      requestId: r.id,
      vendorId: "",
      expected: r.neededBy ?? "",
      notes: "",
      lines: Object.fromEntries(r.lines.map((l) => [l.id, { qty: String(l.qty), cost: l.lastCost ? String(l.lastCost) : "" }])),
    });
  };

  const order = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const data = await post({
        action: "order",
        requestId: draft.requestId,
        vendorId: draft.vendorId,
        expectedDeliveryDate: draft.expected || undefined,
        notes: draft.notes || undefined,
        lines: Object.entries(draft.lines).map(([requestLineId, v]) => ({ requestLineId, qty: v.qty || "0", unitCost: v.cost || "0" })),
      });
      toastSuccess(`Purchase order ${data.poNumber ?? ""} created`, "It goes through the usual approval, then Receiving puts the goods on the point of sale's shelf.");
      setDraft(null);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    if (!declining) return;
    setBusy(true);
    try {
      await post({ action: "decline", requestId: declining.requestId, reason: declining.reason });
      toastSuccess("Request declined", "The point of sale sees your reason.");
      setDeclining(null);
      router.refresh();
    } catch (e) {
      toastError("Could not decline", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!requests.length) return null;

  return (
    <HmsCard
      id="procurement-outlet-requests"
      title="Requests from points of sale"
      description="Stock asked for by points of sale the hotel buys for. The order delivers straight to the point of sale, not a hotel store."
      icon={Store}
      meaning="stock"
      flush
    >
      <ul className="divide-y divide-slate-100">
        {requests.map((r) => {
          const editing = draft?.requestId === r.id ? draft : null;
          const total = editing ? Object.values(editing.lines).reduce((s, v) => s + (Number(v.qty) || 0) * (Number(v.cost) || 0), 0) : 0;
          return (
            <li key={r.id} className="space-y-3 px-5 py-4 text-sm sm:px-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">
                    {r.outletName} · {r.reference}
                  </p>
                  <p className="text-slate-600">
                    {r.lines.length} product{r.lines.length === 1 ? "" : "s"} · asked {day(r.createdAt)}
                    {r.createdByName ? ` by ${r.createdByName}` : ""}
                    {r.neededBy ? ` · needed by ${day(r.neededBy)}` : ""}
                  </p>
                  {r.note ? <p className="text-slate-600">“{r.note}”</p> : null}
                  {r.reopened ? (
                    <HmsPill tone="amber">
                      Order {r.reopened.poNumber} was {r.reopened.poStatus === "rejected" ? "rejected" : "cancelled"}
                    </HmsPill>
                  ) : null}
                </div>
                {!editing && declining?.requestId !== r.id ? (
                  <div className="flex shrink-0 gap-2">
                    <button type="button" className={hmsButton.primary} onClick={() => start(r)}>
                      Create order<span className="sr-only"> for {r.reference}</span>
                    </button>
                    <button type="button" className={hmsButton.secondary} onClick={() => { setDraft(null); setDeclining({ requestId: r.id, reason: "" }); }}>
                      Decline<span className="sr-only"> {r.reference}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {!editing ? (
                <p className="text-slate-700">{r.lines.map((l) => `${l.name} × ${fmtQty(l.qty)}${l.unit ? ` ${l.unit}` : ""}`).join(", ")}</p>
              ) : (
                <div className="space-y-3 rounded-xl border border-slate-200 p-4">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <HmsField id={`or-vendor-${r.id}`} label="Vendor">
                      <select id={`or-vendor-${r.id}`} className={hmsInput} value={editing.vendorId} onChange={(e) => setDraft({ ...editing, vendorId: e.target.value })}>
                        <option value="">Choose a vendor…</option>
                        {vendors.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </HmsField>
                    <HmsField id={`or-date-${r.id}`} label="Expected delivery" optional>
                      <input id={`or-date-${r.id}`} type="date" className={hmsInput} value={editing.expected} onChange={(e) => setDraft({ ...editing, expected: e.target.value })} />
                    </HmsField>
                    <HmsField id={`or-notes-${r.id}`} label="Notes" optional>
                      <input id={`or-notes-${r.id}`} className={hmsInput} value={editing.notes} onChange={(e) => setDraft({ ...editing, notes: e.target.value })} />
                    </HmsField>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[32rem] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                          <th className="py-2 pr-3 font-medium">Product</th>
                          <th className="py-2 pr-3 font-medium">Asked</th>
                          <th className="py-2 pr-3 font-medium">Order qty</th>
                          <th className="py-2 pr-3 font-medium">Unit cost ({currency})</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.lines.map((l) => (
                          <tr key={l.id} className="border-b border-slate-100">
                            <td className="py-2 pr-3 font-medium text-slate-900">
                              {l.name}
                              {l.note ? <span className="block text-xs font-normal text-slate-500">{l.note}</span> : null}
                            </td>
                            <td className="py-2 pr-3 tabular-nums">
                              {fmtQty(l.qty)} {l.unit}
                            </td>
                            <td className="py-2 pr-3">
                              <input
                                className={hmsInput}
                                inputMode="decimal"
                                aria-label={`Order quantity for ${l.name}`}
                                value={editing.lines[l.id]?.qty ?? ""}
                                onChange={(e) => setDraft({ ...editing, lines: { ...editing.lines, [l.id]: { ...editing.lines[l.id], qty: e.target.value } } })}
                              />
                            </td>
                            <td className="py-2 pr-3">
                              <input
                                className={hmsInput}
                                inputMode="decimal"
                                aria-label={`Unit cost for ${l.name}`}
                                value={editing.lines[l.id]?.cost ?? ""}
                                onChange={(e) => setDraft({ ...editing, lines: { ...editing.lines, [l.id]: { ...editing.lines[l.id], cost: e.target.value } } })}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-2 text-right text-sm font-semibold text-slate-900">Total {formatMoney(total, currency)}</p>
                  </div>
                  <p className="text-xs text-slate-600">Set a quantity to 0 to leave that product off the order.</p>
                  {error ? <HmsAlert message={error} /> : null}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={hmsButton.primary} disabled={busy || !editing.vendorId} onClick={order}>
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Create purchase order
                    </button>
                    <button type="button" className={hmsButton.secondary} disabled={busy} onClick={() => setDraft(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {declining?.requestId === r.id ? (
                <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-end">
                  <HmsField id={`decline-${r.id}`} label="Why is it declined?">
                    <input id={`decline-${r.id}`} className={hmsInput} value={declining.reason} onChange={(e) => setDeclining({ ...declining, reason: e.target.value })} />
                  </HmsField>
                  <div className="flex gap-2">
                    <button type="button" className={hmsButton.danger} disabled={busy || !declining.reason.trim()} onClick={decline}>
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Decline
                    </button>
                    <button type="button" className={hmsButton.secondary} disabled={busy} onClick={() => setDeclining(null)}>
                      Keep it
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </HmsCard>
  );
}
