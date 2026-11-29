"use client";

import { useMemo, useState } from "react";
import { ClipboardCheck, Loader2, ScanBarcode } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatMoney } from "@/lib/hms/reports/model";
import { normalizeBarcode } from "@/lib/hms/outlet-product-rules";
import { countVariance, type StockCount } from "@/lib/hms/outlet-stock-rules";

type ProductInfo = { id: string; name: string; barcode: string | null; sku: string | null; unit: string };
type Category = { id: string; name: string };

const fmtQty = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const STATUS: Record<StockCount["status"], { label: string; tone: "blue" | "amber" | "green" | "slate" }> = {
  open: { label: "Counting", tone: "blue" },
  submitted: { label: "Waiting for approval", tone: "amber" },
  approved: { label: "Approved", tone: "green" },
  cancelled: { label: "Cancelled", tone: "slate" },
};

/**
 * Stock counts for a point of sale. Staff count "blind" (they don't see what the system expects) and can scan
 * each item to add one; the HOD sees the differences, then approves (stock is corrected), sends it back or cancels.
 */
export function OutletCountsClient({
  slug,
  outletId,
  canManage,
  paused,
  currency,
  products,
  categories,
  initialCounts,
}: {
  slug: string;
  outletId: string;
  canManage: boolean;
  paused: boolean;
  currency: string;
  products: ProductInfo[];
  categories: Category[];
  initialCounts: StockCount[];
}) {
  const api = `/api/hotel/outlets/${outletId}/counts`;
  const [counts, setCounts] = useState(initialCounts);
  const current = counts.find((c) => c.status === "open" || c.status === "submitted") ?? null;
  const [entered, setEntered] = useState<Record<string, string>>(() =>
    Object.fromEntries((current?.lines ?? []).map((l) => [l.id, l.counted == null ? "" : String(l.counted)])),
  );
  const [categoryId, setCategoryId] = useState("");
  const [scan, setScan] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const writable = !paused;

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; count?: StockCount | null };
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    if (data.count) {
      const c = data.count;
      setCounts((list) => [c, ...list.filter((x) => x.id !== c.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setEntered(Object.fromEntries(c.lines.map((l) => [l.id, l.counted == null ? "" : String(l.counted)])));
    }
    return data;
  };

  const run = async (key: string, body: Record<string, unknown>, done: string) => {
    setBusy(key);
    setError("");
    try {
      await post(body);
      toastSuccess(done);
    } catch (err) {
      setError((err as Error).message);
      toastError("Could not save", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const linesPayload = () => (current ? current.lines.map((l) => ({ lineId: l.id, counted: entered[l.id] ?? "" })) : []);

  const onScan = () => {
    const code = normalizeBarcode(scan);
    setScan("");
    if (!code || !current) return;
    const p = products.find((x) => x.barcode === code) ?? products.find((x) => x.sku?.toLowerCase() === code.toLowerCase());
    const line = p ? current.lines.find((l) => l.productId === p.id) : undefined;
    if (!line) return toastError("Not in this count", p ? `${p.name} isn't part of this count.` : `No product has barcode ${code}.`);
    setEntered((e) => ({ ...e, [line.id]: String((Number(e[line.id]) || 0) + 1) }));
    document.getElementById(`count-${line.id}`)?.scrollIntoView({ block: "center" });
  };

  const preview = current
    ? countVariance(current.lines.map((l) => ({ expected: l.expected, unitCost: l.unitCost, counted: entered[l.id] === "" || entered[l.id] === undefined ? null : Number(entered[l.id]) })))
    : null;
  const showExpected = canManage && current?.status === "submitted";

  return (
    <div className="space-y-6">
      {paused ? <HmsAlert message="This point of sale is paused, so counts can't be changed until it is switched back on." /> : null}

      {!current && writable ? (
        <HmsCard title="Start a count" description="Counts every stock item (or one category). What the system expects is noted now; sales made while counting are allowed for." icon={ClipboardCheck} meaning="stock">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <HmsField id="c-cat" label="What to count">
              <select id="c-cat" className={hmsInput} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">All stock items</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </HmsField>
            <button
              type="button"
              className={hmsButton.primary}
              disabled={busy !== null}
              onClick={() => run("start", { action: "start", categoryId: categoryId || null, scope: categories.find((c) => c.id === categoryId)?.name ?? "All stock" }, "Count started")}
            >
              {busy === "start" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Start counting
            </button>
          </div>
          {error ? (
            <div className="mt-3">
              <HmsAlert message={error} />
            </div>
          ) : null}
        </HmsCard>
      ) : null}

      {current ? (
        <HmsCard
          title={`Count: ${current.scope ?? "All stock"}`}
          description={`Started ${day(current.createdAt)} by ${current.createdByName ?? "—"}.`}
          icon={ClipboardCheck}
          meaning="stock"
          actions={<HmsPill tone={STATUS[current.status].tone}>{STATUS[current.status].label}</HmsPill>}
        >
          <div className="space-y-3">
            {current.status === "open" && writable ? (
              <div className="relative">
                <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                <input
                  className={`${hmsInput} pl-9`}
                  value={scan}
                  placeholder="Scan each item to add one to its count"
                  aria-label="Scan an item"
                  onChange={(e) => setScan(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onScan();
                    }
                  }}
                />
              </div>
            ) : null}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3 font-medium">Product</th>
                    {showExpected ? <th className="py-2 pr-3 text-right font-medium">Expected</th> : null}
                    <th className="py-2 pr-3 font-medium">Counted</th>
                    {showExpected ? <th className="py-2 text-right font-medium">Difference</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {current.lines.map((l) => {
                    const p = productById.get(l.productId);
                    const value = entered[l.id] ?? "";
                    const diff = value === "" ? null : Number(value) - l.expected;
                    return (
                      <tr key={l.id} id={`count-${l.id}`} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-medium text-slate-900">{p?.name ?? "Product"}</td>
                        {showExpected ? <td className="py-2 pr-3 text-right tabular-nums">{fmtQty(l.expected)}</td> : null}
                        <td className="py-2 pr-3">
                          {current.status === "open" && writable ? (
                            <input
                              className={hmsInput}
                              inputMode="decimal"
                              aria-label={`${p?.name ?? "Product"} counted`}
                              value={value}
                              onChange={(e) => setEntered({ ...entered, [l.id]: e.target.value })}
                            />
                          ) : (
                            <span className="tabular-nums">{value === "" ? "Not counted" : fmtQty(Number(value))}</span>
                          )}
                        </td>
                        {showExpected ? (
                          <td className={`py-2 text-right tabular-nums ${diff && diff < 0 ? "font-semibold text-red-700" : diff && diff > 0 ? "text-emerald-700" : ""}`}>
                            {diff == null ? "—" : `${diff > 0 ? "+" : ""}${fmtQty(diff)}`}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {showExpected && preview ? (
              <p className="text-sm text-slate-800">
                {preview.linesOff} product{preview.linesOff === 1 ? "" : "s"} off, worth {formatMoney(preview.value, currency)} at cost
                {preview.uncounted ? ` · ${preview.uncounted} not counted (left as they are)` : ""}.
              </p>
            ) : null}
            {error ? <HmsAlert message={error} /> : null}
            {writable ? (
              <div className="flex flex-wrap gap-2">
                {current.status === "open" ? (
                  <>
                    <button type="button" className={hmsButton.secondary} disabled={busy !== null} onClick={() => run("save", { action: "save", countId: current.id, lines: linesPayload() }, "Saved")}>
                      {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Save for now
                    </button>
                    <button
                      type="button"
                      className={hmsButton.primary}
                      disabled={busy !== null}
                      onClick={() => run("submit", { action: "submit", countId: current.id, lines: linesPayload() }, "Count submitted for approval")}
                    >
                      {busy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Finished counting
                    </button>
                  </>
                ) : null}
                {current.status === "submitted" && canManage ? (
                  <>
                    <button
                      type="button"
                      className={hmsButton.primary}
                      disabled={busy !== null}
                      onClick={() => window.confirm("Approve this count? The stock will be corrected by the differences.") && run("approve", { action: "approve", countId: current.id }, "Count approved, stock corrected")}
                    >
                      {busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Approve and correct stock
                    </button>
                    <button type="button" className={hmsButton.secondary} disabled={busy !== null} onClick={() => run("reopen", { action: "reopen", countId: current.id }, "Sent back for recounting")}>
                      Send back to recount
                    </button>
                  </>
                ) : null}
                {current.status === "submitted" && !canManage ? <p className="text-sm text-slate-600">Waiting for the head of this point of sale to approve it.</p> : null}
                {canManage ? (
                  <button type="button" className={hmsButton.danger} disabled={busy !== null} onClick={() => window.confirm("Cancel this count? Nothing changes.") && run("cancel", { action: "cancel", countId: current.id }, "Count cancelled")}>
                    Cancel count
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </HmsCard>
      ) : null}

      <HmsCard title="Past counts" meaning="stock">
        {counts.filter((c) => c.status === "approved" || c.status === "cancelled").length === 0 ? (
          <p className="text-sm text-slate-600">No finished counts yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">What</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 text-right font-medium">Difference at cost</th>
                  <th className="py-2 font-medium">Approved by</th>
                </tr>
              </thead>
              <tbody>
                {counts
                  .filter((c) => c.status === "approved" || c.status === "cancelled")
                  .map((c) => (
                    <tr key={c.id} className="border-b border-slate-100">
                      <td className="py-2 pr-3">{day(c.approvedAt ?? c.createdAt)}</td>
                      <td className="py-2 pr-3">{c.scope ?? "All stock"}</td>
                      <td className="py-2 pr-3">
                        <HmsPill tone={STATUS[c.status].tone}>{STATUS[c.status].label}</HmsPill>
                      </td>
                      <td className={`py-2 pr-3 text-right tabular-nums ${(c.varianceValue ?? 0) < 0 ? "text-red-700" : ""}`}>{c.varianceValue == null ? "—" : formatMoney(c.varianceValue, currency)}</td>
                      <td className="py-2">{c.approvedByName ?? "—"}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </HmsCard>
    </div>
  );
}
