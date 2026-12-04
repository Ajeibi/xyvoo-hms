"use client";

import { useMemo, useState } from "react";
import { ClipboardList, Loader2, ScanBarcode, Send, X } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { normalizeBarcode } from "@/lib/hms/outlet-product-rules";
import type { OutletPurchaseRequest } from "@/lib/hms/outlet-hotel-purchasing";

type ProductOption = { id: string; name: string; barcode: string | null; sku: string | null; unit: string };
type DraftLine = { productId: string; qty: string; note: string };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Asking the hotel's purchasing team for stock (outlets plan, Phase 6). The HOD scans or picks products and sends the
 * request; everyone who holds the outlet sees where each request stands. When Procurement receives the order, the
 * goods land on this outlet's shelf by themselves.
 */
export function OutletHotelRequestsClient({
  slug,
  outletId,
  canManage,
  paused,
  products,
  initialRequests,
}: {
  slug: string;
  outletId: string;
  canManage: boolean;
  paused: boolean;
  products: ProductOption[];
  initialRequests: OutletPurchaseRequest[];
}) {
  const [requests, setRequests] = useState(initialRequests);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [neededBy, setNeededBy] = useState("");
  const [note, setNote] = useState("");
  const [scan, setScan] = useState("");
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const call = async (body: Record<string, unknown>) => {
    const res = await fetch(`/api/hotel/outlets/${outletId}/purchase-requests`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = (await res.json().catch(() => ({}))) as { request?: OutletPurchaseRequest; error?: string };
    if (!res.ok || !data.request) throw new Error(data.error || "Something went wrong.");
    return data.request;
  };

  const addProduct = (id: string) => {
    if (!productById.has(id)) return;
    setLines((ls) => {
      const at = ls.findIndex((l) => l.productId === id);
      if (at >= 0) return ls.map((l, i) => (i === at ? { ...l, qty: String((Number(l.qty) || 0) + 1) } : l));
      return [...ls, { productId: id, qty: "1", note: "" }];
    });
  };

  const onScan = () => {
    const code = normalizeBarcode(scan);
    setScan("");
    if (!code) return;
    const p = products.find((x) => x.barcode === code) ?? products.find((x) => x.sku?.toLowerCase() === code.toLowerCase());
    if (p) addProduct(p.id);
    else toastError("Not on the product list", `Add ${code} on the Products page first.`);
  };

  const send = async () => {
    setBusy("send");
    setError("");
    try {
      const made = await call({ action: "create", neededBy: neededBy || null, note, lines: lines.map((l) => ({ productId: l.productId, qty: l.qty, note: l.note || undefined })) });
      setRequests((rs) => [made, ...rs]);
      setLines([]);
      setNote("");
      setNeededBy("");
      toastSuccess("Request sent", "The purchasing team will order it. Its status shows below.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const withdraw = async (r: OutletPurchaseRequest) => {
    if (!window.confirm(`Withdraw ${r.reference}? Purchasing won't order it.`)) return;
    setBusy(r.id);
    try {
      const updated = await call({ action: "withdraw", requestId: r.id });
      setRequests((rs) => rs.map((x) => (x.id === r.id ? updated : x)));
      toastSuccess("Request withdrawn");
    } catch (e) {
      toastError("Could not withdraw", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {canManage && !paused ? (
        <HmsCard title="Ask purchasing for stock" description="Scan or pick what you need. The hotel's purchasing team orders it, and it lands on this shelf when they receive it." icon={Send} meaning="stock">
          <div className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                <input
                  className={`${hmsInput} pl-9`}
                  value={scan}
                  placeholder="Scan a barcode to add it"
                  aria-label="Scan a barcode to add it to the request"
                  onChange={(e) => setScan(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onScan();
                    }
                  }}
                />
              </div>
              <select
                className={hmsInput}
                value={pick}
                aria-label="Or pick a product for the request"
                onChange={(e) => {
                  addProduct(e.target.value);
                  setPick("");
                }}
              >
                <option value="">Or pick a product…</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            {lines.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[30rem] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-3 font-medium">Product</th>
                      <th className="py-2 pr-3 font-medium">Quantity</th>
                      <th className="py-2 pr-3 font-medium">Note</th>
                      <th className="py-2 font-medium" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => {
                      const p = productById.get(l.productId);
                      return (
                        <tr key={l.productId} className="border-b border-slate-100">
                          <td className="py-2 pr-3 font-medium text-slate-900">
                            {p?.name}
                            {p?.unit ? <span className="font-normal text-slate-500"> ({p.unit})</span> : null}
                          </td>
                          <td className="py-2 pr-3">
                            <input className={hmsInput} inputMode="decimal" aria-label={`Quantity of ${p?.name ?? "product"}`} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                          </td>
                          <td className="py-2 pr-3">
                            <input className={hmsInput} aria-label={`Note for ${p?.name ?? "product"}`} placeholder="e.g. the blue ones" value={l.note} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                          </td>
                          <td className="py-2 text-right">
                            <button type="button" className={hmsButton.quiet} aria-label={`Remove ${p?.name ?? "product"}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                              <X className="h-4 w-4" aria-hidden />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-600">Nothing added yet.</p>
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <HmsField id="rq-needed" label="Needed by" optional>
                <input id="rq-needed" type="date" className={hmsInput} value={neededBy} onChange={(e) => setNeededBy(e.target.value)} />
              </HmsField>
              <HmsField id="rq-note" label="Note for purchasing" optional>
                <input id="rq-note" className={hmsInput} value={note} onChange={(e) => setNote(e.target.value)} />
              </HmsField>
            </div>
            {error ? <HmsAlert message={error} /> : null}
            <button type="button" className={hmsButton.primary} disabled={!lines.length || busy !== null} onClick={send}>
              {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />} Send to purchasing
            </button>
          </div>
        </HmsCard>
      ) : null}

      <HmsCard title="Requests to purchasing" description="Where each request stands. Delivered goods are already on the shelf." icon={ClipboardList} meaning="stock">
        {requests.length === 0 ? (
          <p className="text-sm text-slate-600">No requests yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {requests.map((r) => (
              <li key={r.id} className="space-y-1 py-3 text-sm">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="font-semibold text-slate-900">
                    {r.reference} <span className="font-normal text-slate-500">· {day(r.createdAt)}{r.createdByName ? ` · ${r.createdByName}` : ""}</span>
                  </p>
                  <div className="flex items-center gap-2">
                    <HmsPill tone={r.stage.tone}>{r.stage.label}</HmsPill>
                    {canManage && !paused && r.status === "submitted" ? (
                      <button type="button" className={hmsButton.quiet} disabled={busy === r.id} onClick={() => withdraw(r)}>
                        Withdraw<span className="sr-only"> {r.reference}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
                <p className="text-slate-700">
                  {r.lines
                    .map((l) => {
                      const got = r.po && l.received > 0 ? ` (${fmtQty(l.received)} arrived)` : "";
                      return `${l.productName} × ${fmtQty(l.qty)}${got}${l.note ? ` (${l.note})` : ""}`;
                    })
                    .join(", ")}
                </p>
                {r.note ? <p className="text-slate-600">Note: {r.note}</p> : null}
                {r.po ? (
                  <p className="text-slate-600">
                    Order {r.po.number}
                    {r.po.vendorName ? ` from ${r.po.vendorName}` : ""}
                    {r.po.expectedDate ? ` · expected ${day(r.po.expectedDate)}` : ""}
                  </p>
                ) : null}
                {r.neededBy && !r.po ? <p className="text-slate-600">Needed by {day(r.neededBy)}</p> : null}
                {r.status === "declined" && r.declineReason ? <p className="text-red-700">Declined: {r.declineReason}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </HmsCard>
    </div>
  );
}
