"use client";

import { useMemo, useState } from "react";
import { Loader2, PackageCheck, Pencil, Plus, ScanBarcode, Truck, Users, X } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import { normalizeBarcode } from "@/lib/hms/outlet-product-rules";
import { purchaseTotal, type Purchase, type Supplier } from "@/lib/hms/outlet-stock-rules";

type ProductOption = { id: string; name: string; barcode: string | null; sku: string | null; avgCost: number; unit: string };
type DraftLine = { productId: string; qty: string; unitCost: string };
type SupplierDraft = { id: string | null; name: string; phone: string; email: string; notes: string };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Deliveries and orders for a point of sale. Anyone who holds it records a delivery that has arrived (scan or pick
 * each product); its HOD also places orders for later, receives or cancels them, and keeps the supplier list.
 */
export function OutletPurchasesClient({
  slug,
  outletId,
  canManage,
  paused,
  hotelBuys,
  currency,
  products,
  initialSuppliers,
  initialPurchases,
  initialDraft,
}: {
  slug: string;
  outletId: string;
  canManage: boolean;
  paused: boolean;
  hotelBuys: boolean;
  currency: string;
  products: ProductOption[];
  initialSuppliers: Supplier[];
  initialPurchases: Purchase[];
  /** A suggested order from the Reorder page (outlets plan, Phase 7), filled in for checking. */
  initialDraft?: { supplierId: string | null; lines: { productId: string; qty: number; unitCost: number }[] } | null;
}) {
  const api = `/api/hotel/outlets/${outletId}`;
  const [suppliers, setSuppliers] = useState(initialSuppliers);
  const [purchases, setPurchases] = useState(initialPurchases);
  const [supplierId, setSupplierId] = useState(initialDraft?.supplierId ?? "");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState(initialDraft ? "Suggested order" : "");
  const [lines, setLines] = useState<DraftLine[]>(() =>
    (initialDraft?.lines ?? []).map((l) => ({ productId: l.productId, qty: String(l.qty), unitCost: l.unitCost ? String(l.unitCost) : "" })),
  );
  const [scan, setScan] = useState("");
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [receiving, setReceiving] = useState<{ purchaseId: string; lines: Record<string, { qty: string; cost: string }> } | null>(null);
  const [supplierDraft, setSupplierDraft] = useState<SupplierDraft | null>(null);
  const [showSuppliers, setShowSuppliers] = useState(false);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const supplierName = (id: string | null) => suppliers.find((s) => s.id === id)?.name ?? "No supplier";
  const draftTotal = purchaseTotal(lines.map((l) => ({ qtyOrdered: Number(l.qty) || 0, qtyReceived: null, unitCost: Number(l.unitCost) || 0 })));

  const call = async <T,>(path: string, body: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${api}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  };

  /** Adds the product, or one more of it when it is already on the delivery. */
  const addProduct = (id: string) => {
    const p = productById.get(id);
    if (!p) return;
    setLines((ls) => {
      const at = ls.findIndex((l) => l.productId === id);
      if (at >= 0) return ls.map((l, i) => (i === at ? { ...l, qty: String((Number(l.qty) || 0) + 1) } : l));
      return [...ls, { productId: id, qty: "1", unitCost: p.avgCost ? String(p.avgCost) : "" }];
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

  const save = async (receiveNow: boolean) => {
    setBusy(receiveNow ? "receive-now" : "order");
    setError("");
    try {
      const data = await call<{ purchase: Purchase }>("/purchases", {
        action: "create",
        supplierId: supplierId || null,
        reference,
        note,
        receiveNow,
        lines: lines.map((l) => ({ productId: l.productId, qty: l.qty, unitCost: l.unitCost || "0" })),
      });
      setPurchases((ps) => [data.purchase, ...ps]);
      setLines([]);
      setReference("");
      setNote("");
      toastSuccess(receiveNow ? "Delivery recorded" : "Order saved", receiveNow ? "The stock is on the shelf." : "Receive it when it arrives.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const receive = async () => {
    if (!receiving) return;
    setBusy(receiving.purchaseId);
    try {
      const data = await call<{ purchase: Purchase }>("/purchases", {
        action: "receive",
        purchaseId: receiving.purchaseId,
        lines: Object.entries(receiving.lines).map(([lineId, v]) => ({ lineId, qtyReceived: v.qty || "0", unitCost: v.cost || "0" })),
      });
      setPurchases((ps) => ps.map((p) => (p.id === data.purchase.id ? data.purchase : p)));
      setReceiving(null);
      toastSuccess("Received", "The stock is on the shelf.");
    } catch (err) {
      toastError("Could not receive", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (p: Purchase) => {
    if (!window.confirm("Cancel this order? Nothing has arrived for it.")) return;
    setBusy(p.id);
    try {
      const data = await call<{ purchase: Purchase }>("/purchases", { action: "cancel", purchaseId: p.id });
      setPurchases((ps) => ps.map((x) => (x.id === p.id ? data.purchase : x)));
      toastSuccess("Order cancelled");
    } catch (err) {
      toastError("Could not cancel", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const saveSupplier = async () => {
    if (!supplierDraft) return;
    setBusy("supplier");
    try {
      const { id, ...fields } = supplierDraft;
      const data = await call<{ supplier: Supplier }>("/suppliers", id ? { action: "update", supplierId: id, ...fields } : { action: "create", ...fields });
      setSuppliers((list) => [...list.filter((s) => s.id !== data.supplier.id), data.supplier].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierDraft(null);
      toastSuccess(id ? "Supplier saved" : "Supplier added");
    } catch (err) {
      toastError("Could not save", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const toggleSupplier = async (s: Supplier) => {
    try {
      const data = await call<{ supplier: Supplier }>("/suppliers", { action: s.active ? "archive" : "restore", supplierId: s.id });
      setSuppliers((list) => list.map((x) => (x.id === s.id ? data.supplier : x)));
    } catch (err) {
      toastError("Could not save", (err as Error).message);
    }
  };

  const writable = !paused;
  const open = purchases.filter((p) => p.status === "ordered");

  return (
    <div className="space-y-6">
      {paused ? <HmsAlert message="This point of sale is paused, so nothing can be received until it is switched back on." /> : null}
      {hotelBuys ? (
        <p className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          The hotel&apos;s purchasing team buys for this point of sale. Ask for stock above: when purchasing receives the order, it goes onto this
          shelf by itself. Record a delivery below only for something bought outside the hotel&apos;s purchasing.
        </p>
      ) : null}

      {writable ? (
        <HmsCard title="Record a delivery" description="Scan or pick each product that arrived, with the quantity and what it cost." icon={Truck} meaning="stock">
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <HmsField id="d-supplier" label="Supplier" optional>
                <select id="d-supplier" className={hmsInput} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">No supplier</option>
                  {suppliers
                    .filter((s) => s.active)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </HmsField>
              <HmsField id="d-ref" label="Invoice or delivery note no." optional>
                <input id="d-ref" className={hmsInput} value={reference} onChange={(e) => setReference(e.target.value)} />
              </HmsField>
              <HmsField id="d-note" label="Note" optional>
                <input id="d-note" className={hmsInput} value={note} onChange={(e) => setNote(e.target.value)} />
              </HmsField>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                <input
                  className={`${hmsInput} pl-9`}
                  value={scan}
                  placeholder="Scan a barcode to add it"
                  aria-label="Scan a barcode to add it"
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
                aria-label="Or pick a product"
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
                <table className="w-full min-w-[32rem] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-3 font-medium">Product</th>
                      <th className="py-2 pr-3 font-medium">Quantity</th>
                      <th className="py-2 pr-3 font-medium">Cost each ({currency})</th>
                      <th className="py-2 pr-3 text-right font-medium">Total</th>
                      <th className="py-2 font-medium" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={l.productId} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-medium text-slate-900">{productById.get(l.productId)?.name}</td>
                        <td className="py-2 pr-3">
                          <input className={hmsInput} inputMode="decimal" aria-label="Quantity" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                        </td>
                        <td className="py-2 pr-3">
                          <input className={hmsInput} inputMode="decimal" aria-label="Cost each" value={l.unitCost} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, unitCost: e.target.value } : x)))} />
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatMoney((Number(l.qty) || 0) * (Number(l.unitCost) || 0), currency)}</td>
                        <td className="py-2 text-right">
                          <button type="button" className={hmsButton.quiet} aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                            <X className="h-4 w-4" aria-hidden />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-right text-sm font-semibold text-slate-900">Total {formatMoney(draftTotal, currency)}</p>
              </div>
            ) : (
              <p className="text-sm text-slate-600">Nothing added yet.</p>
            )}
            {error ? <HmsAlert message={error} /> : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={hmsButton.primary} disabled={!lines.length || busy !== null} onClick={() => save(true)}>
                {busy === "receive-now" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <PackageCheck className="h-4 w-4" aria-hidden />} It has arrived
              </button>
              {canManage ? (
                <button type="button" className={hmsButton.secondary} disabled={!lines.length || busy !== null} onClick={() => save(false)}>
                  {busy === "order" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Save as an order for later
                </button>
              ) : null}
            </div>
          </div>
        </HmsCard>
      ) : null}

      {open.length ? (
        <HmsCard title="Waiting to arrive" description="Orders placed with a supplier. Receive one when it comes in." icon={Truck} meaning="stock">
          <ul className="divide-y divide-slate-100">
            {open.map((p) => (
              <li key={p.id} className="py-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm">
                    <p className="font-semibold text-slate-900">
                      {supplierName(p.supplierId)}
                      {p.reference ? <span className="font-normal text-slate-500"> · {p.reference}</span> : null}
                    </p>
                    <p className="text-slate-600">
                      {p.lines.length} product{p.lines.length === 1 ? "" : "s"} · {formatMoney(p.totalCost, currency)} · ordered {day(p.createdAt)}
                    </p>
                  </div>
                  {writable ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={hmsButton.small}
                        onClick={() =>
                          setReceiving({
                            purchaseId: p.id,
                            lines: Object.fromEntries(p.lines.map((l) => [l.id, { qty: String(l.qtyOrdered), cost: String(l.unitCost) }])),
                          })
                        }
                      >
                        <PackageCheck className="h-4 w-4" aria-hidden /> Receive
                      </button>
                      {canManage ? (
                        <button type="button" className={hmsButton.danger} disabled={busy === p.id} onClick={() => cancel(p)}>
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {receiving?.purchaseId === p.id ? (
                  <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-3">
                    <p className="text-sm text-slate-700">Change any quantity that didn&apos;t arrive as ordered (0 if none came).</p>
                    {p.lines.map((l) => (
                      <div key={l.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_8rem_8rem] sm:items-center">
                        <span className="text-sm font-medium text-slate-900">
                          {productById.get(l.productId)?.name ?? "Product"} <span className="font-normal text-slate-500">(ordered {fmtQty(l.qtyOrdered)})</span>
                        </span>
                        <input
                          className={hmsInput}
                          inputMode="decimal"
                          aria-label="Quantity received"
                          value={receiving.lines[l.id]?.qty ?? ""}
                          onChange={(e) => setReceiving({ ...receiving, lines: { ...receiving.lines, [l.id]: { ...receiving.lines[l.id], qty: e.target.value } } })}
                        />
                        <input
                          className={hmsInput}
                          inputMode="decimal"
                          aria-label="Cost each"
                          value={receiving.lines[l.id]?.cost ?? ""}
                          onChange={(e) => setReceiving({ ...receiving, lines: { ...receiving.lines, [l.id]: { ...receiving.lines[l.id], cost: e.target.value } } })}
                        />
                      </div>
                    ))}
                    <div className="flex gap-2">
                      <button type="button" className={hmsButton.primary} disabled={busy === p.id} onClick={receive}>
                        {busy === p.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Put on the shelf
                      </button>
                      <button type="button" className={hmsButton.secondary} onClick={() => setReceiving(null)}>
                        Not now
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </HmsCard>
      ) : null}

      <HmsCard title="Deliveries" icon={PackageCheck} meaning="stock">
        {purchases.filter((p) => p.status !== "ordered").length === 0 ? (
          <p className="text-sm text-slate-600">No deliveries yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">Supplier</th>
                  <th className="py-2 pr-3 font-medium">Products</th>
                  <th className="py-2 pr-3 text-right font-medium">Cost</th>
                  <th className="py-2 font-medium">Received by</th>
                </tr>
              </thead>
              <tbody>
                {purchases
                  .filter((p) => p.status !== "ordered")
                  .map((p) => (
                    <tr key={p.id} className="border-b border-slate-100">
                      <td className="py-2 pr-3">{day(p.receivedAt ?? p.createdAt)}</td>
                      <td className="py-2 pr-3">
                        {supplierName(p.supplierId)}
                        {p.reference ? <span className="block text-xs text-slate-500">{p.reference}</span> : null}
                      </td>
                      <td className="py-2 pr-3">
                        {p.lines.map((l) => `${productById.get(l.productId)?.name ?? "Product"} × ${fmtQty(l.qtyReceived ?? l.qtyOrdered)}`).join(", ")}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatMoney(p.totalCost, currency)}</td>
                      <td className="py-2">{p.status === "cancelled" ? <HmsPill tone="slate">Cancelled</HmsPill> : (p.receivedByName ?? "—")}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>

      <HmsCard
        title="Suppliers"
        icon={Users}
        meaning="stock"
        actions={
          <button type="button" className={hmsButton.small} onClick={() => setShowSuppliers((s) => !s)}>
            {showSuppliers ? "Hide" : `Show (${suppliers.filter((s) => s.active).length})`}
          </button>
        }
      >
        {showSuppliers ? (
          <div className="space-y-3">
            <ul className="divide-y divide-slate-100">
              {suppliers.map((s) => (
                <li key={s.id} className={`flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between ${s.active ? "" : "text-slate-400"}`}>
                  <span>
                    <span className="font-medium">{s.name}</span>
                    {[s.phone, s.email].filter(Boolean).length ? <span className="text-slate-500"> · {[s.phone, s.email].filter(Boolean).join(" · ")}</span> : null}
                    {!s.active ? <HmsPill tone="amber">Archived</HmsPill> : null}
                  </span>
                  {canManage && writable ? (
                    <span className="flex gap-1">
                      <button type="button" className={hmsButton.quiet} onClick={() => setSupplierDraft({ id: s.id, name: s.name, phone: s.phone ?? "", email: s.email ?? "", notes: s.notes ?? "" })}>
                        <Pencil className="h-4 w-4" aria-hidden /> Edit
                      </button>
                      <button type="button" className={hmsButton.quiet} onClick={() => toggleSupplier(s)}>
                        {s.active ? "Archive" : "Restore"}
                      </button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {canManage && writable ? (
              supplierDraft ? (
                <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-2">
                  <HmsField id="s-name" label="Name">
                    <input id="s-name" className={hmsInput} value={supplierDraft.name} onChange={(e) => setSupplierDraft({ ...supplierDraft, name: e.target.value })} />
                  </HmsField>
                  <HmsField id="s-phone" label="Phone" optional>
                    <input id="s-phone" className={hmsInput} value={supplierDraft.phone} onChange={(e) => setSupplierDraft({ ...supplierDraft, phone: e.target.value })} />
                  </HmsField>
                  <HmsField id="s-email" label="Email" optional>
                    <input id="s-email" className={hmsInput} value={supplierDraft.email} onChange={(e) => setSupplierDraft({ ...supplierDraft, email: e.target.value })} />
                  </HmsField>
                  <HmsField id="s-notes" label="Notes" optional>
                    <input id="s-notes" className={hmsInput} value={supplierDraft.notes} onChange={(e) => setSupplierDraft({ ...supplierDraft, notes: e.target.value })} />
                  </HmsField>
                  <div className="flex gap-2 md:col-span-2">
                    <button type="button" className={hmsButton.primary} disabled={busy === "supplier" || !supplierDraft.name.trim()} onClick={saveSupplier}>
                      {busy === "supplier" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Save supplier
                    </button>
                    <button type="button" className={hmsButton.secondary} onClick={() => setSupplierDraft(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className={hmsButton.secondary} onClick={() => setSupplierDraft({ id: null, name: "", phone: "", email: "", notes: "" })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add supplier
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </HmsCard>
    </div>
  );
}
