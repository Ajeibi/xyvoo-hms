"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import { Archive, Camera, Download, FileUp, Loader2, Pencil, Plus, Printer, RotateCcw, ScanBarcode, Tags, X } from "lucide-react";
import { HmsAlert, HmsCard, HmsField, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { inStoreEan13 } from "@/lib/hms/barcode-ean13";
import { formatMoney } from "@/lib/hms/reports/model";
import type { OutletTemplate } from "@/lib/hms/outlet-keys";
import {
  PRODUCT_KINDS,
  defaultKindFor,
  kindLabel,
  normalizeBarcode,
  productsToCsvRows,
  type ImportPlan,
  type OutletCategory,
  type OutletProduct,
  type OutletProductKind,
} from "@/lib/hms/outlet-product-rules";
import { EMPTY_SETUP, MAX_USES, TIME_PRESETS, formatMinutes, serviceCost, type ServiceSetup } from "@/lib/hms/outlet-service-rules";

type UseDraft = { consumableId: string; qty: string };

type Draft = {
  /** Service set-up (Phase 8): the time it sells and what it uses up each time. */
  minutes: string;
  uses: UseDraft[];
  name: string;
  kind: OutletProductKind;
  categoryId: string;
  barcode: string;
  sku: string;
  unit: string;
  sellPrice: string;
  avgCost: string;
  taxable: boolean;
  reorderPoint: string;
  leadDays: string;
  safetyDays: string;
};

const draftFrom = (p: OutletProduct, setup: ServiceSetup = EMPTY_SETUP): Draft => ({
  minutes: setup.minutes == null ? "" : String(setup.minutes),
  uses: setup.uses.map((u) => ({ consumableId: u.consumableId, qty: String(u.qty) })),
  name: p.name,
  kind: p.kind,
  categoryId: p.categoryId ?? "",
  barcode: p.barcode ?? "",
  sku: p.sku ?? "",
  unit: p.unit,
  sellPrice: String(p.sellPrice),
  avgCost: String(p.avgCost),
  taxable: p.taxable,
  reorderPoint: p.reorderPoint == null ? "" : String(p.reorderPoint),
  leadDays: String(p.leadDays),
  safetyDays: String(p.safetyDays),
});

const emptyDraft = (kind: OutletProductKind, barcode = ""): Draft => ({
  minutes: "",
  uses: [],
  name: "",
  kind,
  categoryId: "",
  barcode,
  sku: "",
  unit: "each",
  sellPrice: "",
  avgCost: "",
  taxable: true,
  reorderPoint: "",
  leadDays: "3",
  safetyDays: "2",
});

type BarcodeDetectorLike = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * A point of sale's products: scan a barcode to find or add one, edit prices, categories, import and export a
 * spreadsheet, and print barcode labels. Staff see the list; the HOD (or an owner/admin) changes it.
 */
export function OutletProductsClient({
  slug,
  outlet,
  canManage,
  currency,
  initialProducts,
  initialCategories,
  initialSetups = {},
  servicesAvailable = false,
}: {
  slug: string;
  outlet: { id: string; name: string; template: OutletTemplate; paused: boolean };
  canManage: boolean;
  currency: string;
  initialProducts: OutletProduct[];
  initialCategories: OutletCategory[];
  /** Service set-ups by product id (outlets plan, Phase 8). */
  initialSetups?: Record<string, ServiceSetup>;
  /** False until migration 20270107100000 has run. */
  servicesAvailable?: boolean;
}) {
  const api = `/api/hotel/outlets/${outlet.id}`;
  const [products, setProducts] = useState(initialProducts);
  const [setups, setSetups] = useState(initialSetups);
  const [categories, setCategories] = useState(initialCategories);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [scan, setScan] = useState("");
  const [highlight, setHighlight] = useState<string | null>(null);
  const [showCategories, setShowCategories] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [importState, setImportState] = useState<{ rows: Record<string, unknown>[]; plan: ImportPlan; file: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [camera, setCamera] = useState(false);
  const [cameraSupported, setCameraSupported] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const writable = canManage && !outlet.paused;

  useEffect(() => setCameraSupported(typeof window !== "undefined" && "BarcodeDetector" in window), []);

  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const avgCost = useMemo(() => new Map(products.map((p) => [p.id, p.avgCost])), [products]);
  /** What a service can use up: stock items and used-up items still on the list. */
  const usable = useMemo(() => products.filter((p) => p.active && p.kind !== "service"), [products]);
  const setupOf = (id: string) => setups[id] ?? EMPTY_SETUP;
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(
      (p) =>
        (showArchived || p.active) &&
        (!categoryFilter || (categoryFilter === "none" ? !p.categoryId : p.categoryId === categoryFilter)) &&
        (!kindFilter || p.kind === kindFilter) &&
        (!q || p.name.toLowerCase().includes(q) || p.barcode?.toLowerCase().includes(q) || p.sku?.toLowerCase().includes(q)),
    );
  }, [products, search, categoryFilter, kindFilter, showArchived]);

  const call = async <T,>(path: string, method: string, body: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${api}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, ...body }) });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  };

  const upsert = (p: OutletProduct) => setProducts((list) => [...list.filter((x) => x.id !== p.id), p].sort((a, b) => a.name.localeCompare(b.name)));

  /** What a scan or Enter in the box does: open the product, or start a new one with that barcode. */
  const lookup = (raw: string) => {
    const code = normalizeBarcode(raw);
    if (!code) return;
    const found = products.find((p) => p.barcode === code) ?? products.find((p) => p.sku?.toLowerCase() === code.toLowerCase());
    setScan("");
    if (found) {
      setHighlight(found.id);
      setShowArchived((s) => s || !found.active);
      if (writable) setEditing({ id: found.id, draft: draftFrom(found, setupOf(found.id)) });
      document.getElementById(`product-${found.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (writable) {
      setEditing({ id: null, draft: emptyDraft(defaultKindFor(outlet.template), code) });
      setFormError("");
      toastSuccess("New barcode", "Not on the list yet. Fill in the rest to add it.");
    } else {
      toastError("Not found", `No product here has barcode ${code}.`);
    }
  };

  // Camera scanning where the browser can read barcodes (Chrome on Android, for example).
  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        const Detector = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
        const detector = new Detector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        while (!stop) {
          const codes = await detector.detect(videoRef.current).catch(() => []);
          if (codes[0]?.rawValue) {
            lookup(codes[0].rawValue);
            setCamera(false);
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        toastError("Camera not available", "Allow the camera for this site, or use a barcode scanner.");
        setCamera(false);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setFormError("");
    const d = editing.draft;
    const payload = {
      name: d.name,
      kind: d.kind,
      categoryId: d.categoryId || null,
      barcode: d.barcode,
      sku: d.sku,
      unit: d.unit || "each",
      sellPrice: d.kind === "consumable" ? "0" : d.sellPrice || "0",
      avgCost: d.avgCost || "0",
      taxable: d.taxable,
      reorderPoint: d.kind === "service" ? "" : d.reorderPoint,
      leadDays: d.leadDays || "0",
      safetyDays: d.safetyDays || "0",
    };
    try {
      const data = editing.id
        ? await call<{ product: OutletProduct }>("/products", "PATCH", { action: "update", productId: editing.id, ...payload })
        : await call<{ product: OutletProduct }>("/products", "POST", payload);
      upsert(data.product);
      // The service set-up is saved next (a new product needs its id first). A product that stops being a
      // service drops its set-up.
      const had = editing.id ? setupOf(editing.id) : EMPTY_SETUP;
      const hadSetup = had.minutes != null || had.uses.length > 0;
      const wantSetup = d.kind === "service" && (d.minutes.trim() !== "" || d.uses.some((u) => u.consumableId));
      if (servicesAvailable && (wantSetup || hadSetup)) {
        const setupBody =
          d.kind === "service"
            ? { minutes: d.minutes.trim(), uses: d.uses.filter((u) => u.consumableId).map((u) => ({ consumableId: u.consumableId, qty: u.qty || "1" })) }
            : { minutes: "", uses: [] };
        try {
          const saved = await call<{ setup: ServiceSetup }>("/products/service", "POST", { productId: data.product.id, ...setupBody });
          setSetups((s) => ({ ...s, [data.product.id]: saved.setup }));
        } catch (err) {
          // The product itself is saved: keep the form open on it so the set-up can be fixed.
          setEditing({ id: data.product.id, draft: { ...d } });
          setFormError(`Saved ${data.product.name}, but not its time or used-up items: ${(err as Error).message}`);
          return;
        }
      }
      setHighlight(data.product.id);
      setEditing(null);
      toastSuccess(editing.id ? "Saved" : `${data.product.name} added`);
      scanRef.current?.focus();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (p: OutletProduct) => {
    try {
      const data = await call<{ product: OutletProduct }>("/products", "PATCH", { action: p.active ? "archive" : "restore", productId: p.id });
      upsert(data.product);
      toastSuccess(p.active ? `${p.name} archived` : `${p.name} back on the list`);
    } catch (err) {
      toastError("Could not save", (err as Error).message);
    }
  };

  const categoryAction = async (body: Record<string, unknown>, done: string) => {
    try {
      const data = await call<{ category: OutletCategory | null }>("/categories", "POST", body);
      if (body.action === "delete") {
        setCategories((list) => list.filter((c) => c.id !== body.categoryId));
        setProducts((list) => list.map((p) => (p.categoryId === body.categoryId ? { ...p, categoryId: null } : p)));
      } else if (data.category) {
        const c = data.category;
        setCategories((list) => [...list.filter((x) => x.id !== c.id), c].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)));
      }
      toastSuccess(done);
      return true;
    } catch (err) {
      toastError("Could not save", (err as Error).message);
      return false;
    }
  };

  const readImport = (file: File) => {
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (parsed) => {
        setImporting(true);
        try {
          const data = await call<{ plan: ImportPlan }>("/products/import", "POST", { rows: parsed.data, apply: false });
          setImportState({ rows: parsed.data, plan: data.plan, file: file.name });
        } catch (err) {
          toastError("Could not read the file", (err as Error).message);
        } finally {
          setImporting(false);
        }
      },
      error: () => toastError("Could not read the file", "Save it as CSV and try again."),
    });
  };

  const applyImport = async () => {
    if (!importState) return;
    setImporting(true);
    try {
      const data = await call<{ result: { created: number; updated: number; failed: { row: number; name: string; error: string }[] } }>("/products/import", "POST", {
        rows: importState.rows,
        apply: true,
      });
      const fresh = await fetch(`${api}/products?slug=${encodeURIComponent(slug)}`, { cache: "no-store" }).then((r) => r.json());
      setProducts(fresh.products ?? products);
      setCategories(fresh.categories ?? categories);
      setImportState(null);
      const { created, updated, failed } = data.result;
      toastSuccess("Import done", `${created} added, ${updated} updated${failed.length ? `, ${failed.length} could not be saved` : ""}.`);
      if (failed.length) toastError("Some rows were not saved", failed.slice(0, 3).map((f) => `Row ${f.row}: ${f.error}`).join(" "));
    } catch (err) {
      toastError("Import failed", (err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const exportCsv = (empty: boolean) => {
    const rows = productsToCsvRows(empty ? [] : products.filter((p) => p.active), categories);
    download(empty ? `${outlet.name} products template.csv` : `${outlet.name} products.csv`, Papa.unparse(rows));
  };

  const printLabels = async () => {
    let ids = [...selected];
    const missing = products.filter((p) => selected.has(p.id) && !p.barcode);
    if (missing.length) {
      if (!writable) {
        toastError("Some have no barcode", "Ask the head of this point of sale to give them barcodes first.");
        return;
      }
      if (!window.confirm(`${missing.length} of these have no barcode. Give them new in-store barcodes now?`)) {
        ids = ids.filter((id) => !missing.some((m) => m.id === id));
      } else {
        try {
          const data = await call<{ products: OutletProduct[] }>("/products/barcodes", "POST", { productIds: missing.map((m) => m.id) });
          data.products.forEach(upsert);
        } catch (err) {
          toastError("Could not make barcodes", (err as Error).message);
          return;
        }
      }
    }
    if (!ids.length) return;
    window.open(`/hms/${slug}/outlets/${outlet.id}/products/labels?ids=${ids.join(",")}`, "_blank", "noopener");
  };

  const d = editing?.draft;
  const setD = (patch: Partial<Draft>) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, ...patch } } : e));
  const allVisibleSelected = visible.length > 0 && visible.every((p) => selected.has(p.id));

  return (
    <div className="space-y-6">
      {outlet.paused ? <HmsAlert message="This point of sale is paused, so its products can't be changed until it is switched back on." /> : null}

      <HmsCard title="Scan or search" description="Scan a barcode (or type it and press Enter) to find a product. A barcode that isn't on the list starts a new product." icon={ScanBarcode} meaning="stock">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            ref={scanRef}
            autoFocus
            className={hmsInput}
            value={scan}
            placeholder="Scan a barcode"
            aria-label="Scan a barcode"
            onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                lookup(scan);
              }
            }}
          />
          {cameraSupported ? (
            <button type="button" className={hmsButton.secondary} onClick={() => setCamera(true)}>
              <Camera className="h-4 w-4" aria-hidden /> Camera
            </button>
          ) : null}
          {writable ? (
            <button
              type="button"
              className={hmsButton.primary}
              onClick={() => {
                setFormError("");
                setEditing({ id: null, draft: emptyDraft(defaultKindFor(outlet.template)) });
              }}
            >
              <Plus className="h-4 w-4" aria-hidden /> Add product
            </button>
          ) : null}
        </div>
        {camera ? (
          <div className="mt-3 space-y-2">
            <video ref={videoRef} className="w-full max-w-sm rounded-xl bg-black" muted playsInline />
            <button type="button" className={hmsButton.small} onClick={() => setCamera(false)}>
              <X className="h-4 w-4" aria-hidden /> Stop camera
            </button>
          </div>
        ) : null}
      </HmsCard>

      {editing && d ? (
        <HmsCard title={editing.id ? `Edit ${d.name || "product"}` : "New product"} icon={editing.id ? Pencil : Plus} meaning="stock">
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <HmsField id="p-name" label="Name">
                <input id="p-name" className={hmsInput} value={d.name} onChange={(e) => setD({ name: e.target.value })} autoFocus={!editing.id} />
              </HmsField>
              <HmsField id="p-cat" label="Category" optional>
                <select id="p-cat" className={hmsInput} value={d.categoryId} onChange={(e) => setD({ categoryId: e.target.value })}>
                  <option value="">No category</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </HmsField>
            </div>
            <div>
              <p className="mb-2 text-sm font-medium text-slate-800">What it is</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup">
                {PRODUCT_KINDS.map((k) => (
                  <label key={k.key} className={`flex cursor-pointer gap-2 rounded-xl border p-3 text-sm ${d.kind === k.key ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-white"}`}>
                    <input type="radio" name="p-kind" className="mt-1" checked={d.kind === k.key} onChange={() => setD({ kind: k.key })} />
                    <span>
                      <span className="block font-semibold text-slate-900">{k.label}</span>
                      <span className="block text-slate-600">{k.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <HmsField id="p-barcode" label="Barcode" optional hint="Scan it into this box, or make an in-store one.">
                <div className="flex gap-2">
                  <input id="p-barcode" className={hmsInput} value={d.barcode} onChange={(e) => setD({ barcode: e.target.value })} />
                  <button type="button" className={hmsButton.small} title="Make an in-store barcode" onClick={() => setD({ barcode: inStoreEan13() })}>
                    Make
                  </button>
                </div>
              </HmsField>
              <HmsField id="p-sku" label="SKU / code" optional>
                <input id="p-sku" className={hmsInput} value={d.sku} onChange={(e) => setD({ sku: e.target.value })} />
              </HmsField>
              <HmsField id="p-unit" label="Sold by" hint="each, hour, page, kg...">
                <input id="p-unit" className={hmsInput} value={d.unit} onChange={(e) => setD({ unit: e.target.value })} />
              </HmsField>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {d.kind !== "consumable" ? (
                <HmsField id="p-price" label={`Price (${currency})`}>
                  <input id="p-price" inputMode="decimal" className={hmsInput} value={d.sellPrice} onChange={(e) => setD({ sellPrice: e.target.value })} />
                </HmsField>
              ) : null}
              {d.kind !== "service" ? (
                <HmsField id="p-cost" label={`Cost price (${currency})`} optional hint="Deliveries update this once stock is recorded.">
                  <input id="p-cost" inputMode="decimal" className={hmsInput} value={d.avgCost} onChange={(e) => setD({ avgCost: e.target.value })} />
                </HmsField>
              ) : null}
              {d.kind !== "consumable" ? (
                <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-800">
                  <input type="checkbox" checked={d.taxable} onChange={(e) => setD({ taxable: e.target.checked })} /> Tax applies to this item
                </label>
              ) : null}
            </div>
            {d.kind !== "service" ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <HmsField id="p-reorder" label="Reorder when down to" optional hint="Leave empty to work it out from sales.">
                  <input id="p-reorder" inputMode="decimal" className={hmsInput} value={d.reorderPoint} onChange={(e) => setD({ reorderPoint: e.target.value })} />
                </HmsField>
                <HmsField id="p-lead" label="Days a delivery takes">
                  <input id="p-lead" inputMode="numeric" className={hmsInput} value={d.leadDays} onChange={(e) => setD({ leadDays: e.target.value })} />
                </HmsField>
                <HmsField id="p-safety" label="Extra days to keep">
                  <input id="p-safety" inputMode="numeric" className={hmsInput} value={d.safetyDays} onChange={(e) => setD({ safetyDays: e.target.value })} />
                </HmsField>
              </div>
            ) : null}
            {d.kind === "service" ? (
              servicesAvailable ? (
                <div className="space-y-4 rounded-xl border border-slate-200 p-3">
                  <HmsField id="p-minutes" label="Time it sells, in minutes" optional hint="For a time item such as 1 hour browsing. The till adds up the time sold. No running clock.">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        id="p-minutes"
                        inputMode="numeric"
                        className={`${hmsInput} max-w-32`}
                        value={d.minutes}
                        onChange={(e) => setD({ minutes: e.target.value })}
                      />
                      {TIME_PRESETS.map((m) => (
                        <button key={m} type="button" className={hmsButton.small} aria-pressed={d.minutes === String(m)} onClick={() => setD({ minutes: String(m) })}>
                          {formatMinutes(m)}
                        </button>
                      ))}
                    </div>
                  </HmsField>
                  <div>
                    <p className="text-sm font-medium text-slate-800">Uses up each time <span className="font-normal text-slate-500">(optional)</span></p>
                    <p className="mb-2 text-sm text-slate-600">Stock taken off the shelf every time this is sold, such as 1 sheet of paper for printing a page.</p>
                    {d.uses.length ? (
                      <ul className="mb-2 space-y-2">
                        {d.uses.map((u, i) => {
                          const used = productById.get(u.consumableId);
                          return (
                            <li key={i} className="flex flex-wrap items-center gap-2">
                              <select
                                className={`${hmsInput} min-w-48 flex-1`}
                                aria-label="Item used up"
                                value={u.consumableId}
                                onChange={(e) => setD({ uses: d.uses.map((x, j) => (j === i ? { ...x, consumableId: e.target.value } : x)) })}
                              >
                                <option value="">Pick an item</option>
                                {usable
                                  .filter((p) => p.id === u.consumableId || !d.uses.some((x) => x.consumableId === p.id))
                                  .map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                              </select>
                              <input
                                inputMode="decimal"
                                className={`${hmsInput} w-24`}
                                aria-label="How many each time"
                                value={u.qty}
                                onChange={(e) => setD({ uses: d.uses.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)) })}
                              />
                              <span className="text-sm text-slate-600">{used?.unit ?? ""}</span>
                              <button type="button" className={hmsButton.quiet} aria-label="Remove" onClick={() => setD({ uses: d.uses.filter((_, j) => j !== i) })}>
                                <X className="h-4 w-4" aria-hidden />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {usable.length ? (
                      <button
                        type="button"
                        className={hmsButton.small}
                        disabled={d.uses.length >= MAX_USES}
                        onClick={() => setD({ uses: [...d.uses, { consumableId: "", qty: "1" }] })}
                      >
                        <Plus className="h-4 w-4" aria-hidden /> Add an item
                      </button>
                    ) : (
                      <p className="text-sm text-slate-600">Add the stock it uses (as a &ldquo;Used up, not sold&rdquo; product) first, then pick it here.</p>
                    )}
                    {d.uses.some((u) => u.consumableId) ? (
                      <p className="mt-2 text-sm text-slate-700">
                        Costs about{" "}
                        {formatMoney(
                          serviceCost(
                            d.uses.filter((u) => u.consumableId).map((u) => ({ consumableId: u.consumableId, qty: Number(u.qty) || 0 })),
                            avgCost,
                          ),
                          currency,
                        )}{" "}
                        each time, at today&apos;s cost prices.
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <p className="rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600">
                  Time items and stock used up per service come with a database update (20270107100000) that hasn&apos;t been run yet.
                </p>
              )
            ) : null}
            {formError ? <HmsAlert message={formError} /> : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={hmsButton.primary} disabled={saving || !d.name.trim()} onClick={save}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} {editing.id ? "Save" : "Add product"}
              </button>
              <button type="button" className={hmsButton.secondary} onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </div>
        </HmsCard>
      ) : null}

      {importState ? (
        <HmsCard
          title={`Import ${importState.file}`}
          description="Nothing is saved until you press Import. For products already on the list, only the cells you filled in change."
          icon={FileUp}
          meaning="stock"
        >
          <p className="text-sm text-slate-800">
            {importState.plan.creates} new, {importState.plan.updates} updated (matched by barcode or SKU)
            {importState.plan.errors ? `, ${importState.plan.errors} rows skipped` : ""}.
            {importState.plan.newCategories.length ? ` New categories: ${importState.plan.newCategories.join(", ")}.` : ""}
          </p>
          {importState.plan.errors ? (
            <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-sm text-red-800">
              {importState.plan.rows
                .filter((r) => r.action === "error")
                .map((r) => (
                  <li key={r.row}>
                    Row {r.row}
                    {r.name ? ` (${r.name})` : ""}: {"error" in r ? r.error : ""}
                  </li>
                ))}
            </ul>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={hmsButton.primary} disabled={importing || importState.plan.creates + importState.plan.updates === 0} onClick={applyImport}>
              {importing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null} Import
            </button>
            <button type="button" className={hmsButton.secondary} onClick={() => setImportState(null)}>
              Cancel
            </button>
          </div>
        </HmsCard>
      ) : null}

      <HmsCard
        title="Products"
        description={`${products.filter((p) => p.active).length} on the list${products.some((p) => !p.active) ? `, ${products.filter((p) => !p.active).length} archived` : ""}.`}
        icon={Tags}
        meaning="stock"
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" className={hmsButton.small} disabled={!selected.size} onClick={printLabels}>
              <Printer className="h-4 w-4" aria-hidden /> Labels{selected.size ? ` (${selected.size})` : ""}
            </button>
            <button type="button" className={hmsButton.small} onClick={() => exportCsv(false)}>
              <Download className="h-4 w-4" aria-hidden /> Export
            </button>
            {writable ? (
              <>
                <label className={`${hmsButton.small} cursor-pointer`}>
                  {importing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileUp className="h-4 w-4" aria-hidden />} Import
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) readImport(f);
                      e.target.value = "";
                    }}
                  />
                </label>
                <button type="button" className={hmsButton.small} onClick={() => exportCsv(true)}>
                  Template
                </button>
                <button type="button" className={hmsButton.small} onClick={() => setShowCategories((s) => !s)}>
                  Categories
                </button>
              </>
            ) : null}
          </div>
        }
      >
        {showCategories && writable ? (
          <div className="mb-4 rounded-xl border border-slate-200 p-3">
            <p className="mb-2 text-sm font-medium text-slate-800">Categories</p>
            <ul className="mb-3 flex flex-wrap gap-2">
              {categories.map((c) => (
                <li key={c.id} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-sm">
                  {c.name}
                  <button
                    type="button"
                    className={hmsButton.quiet}
                    aria-label={`Rename ${c.name}`}
                    onClick={() => {
                      const name = window.prompt("New name", c.name);
                      if (name && name.trim() !== c.name) categoryAction({ action: "rename", categoryId: c.id, name }, "Renamed");
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={hmsButton.quiet}
                    aria-label={`Remove ${c.name}`}
                    onClick={() => window.confirm(`Remove ${c.name}? Its products stay, with no category.`) && categoryAction({ action: "delete", categoryId: c.id }, "Removed")}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (newCategory.trim() && (await categoryAction({ action: "create", name: newCategory }, "Category added"))) setNewCategory("");
              }}
            >
              <input className={hmsInput} value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder="New category, e.g. Books" aria-label="New category name" />
              <button type="submit" className={hmsButton.secondary}>
                Add
              </button>
            </form>
          </div>
        ) : null}

        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
          <input className={hmsInput} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, barcode, SKU" aria-label="Search products" />
          <select className={hmsInput} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            <option value="none">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select className={hmsInput} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} aria-label="Kind">
            <option value="">All kinds</option>
            {PRODUCT_KINDS.map((k) => (
              <option key={k.key} value={k.key}>
                {k.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
          </label>
        </div>

        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-600">{products.length ? "Nothing matches." : "No products yet. Scan a barcode or press Add product to start."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-2">
                    <input
                      type="checkbox"
                      aria-label="Select all shown"
                      checked={allVisibleSelected}
                      onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((p) => p.id)))}
                    />
                  </th>
                  <th className="py-2 pr-3 font-medium">Product</th>
                  <th className="py-2 pr-3 font-medium">Barcode</th>
                  <th className="py-2 pr-3 font-medium">Kind</th>
                  <th className="py-2 pr-3 text-right font-medium">Price</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => (
                  <tr key={p.id} id={`product-${p.id}`} className={`border-b border-slate-100 ${highlight === p.id ? "bg-blue-50" : ""} ${p.active ? "" : "text-slate-400"}`}>
                    <td className="py-2 pr-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${p.name}`}
                        checked={selected.has(p.id)}
                        onChange={() =>
                          setSelected((s) => {
                            const n = new Set(s);
                            if (n.has(p.id)) n.delete(p.id);
                            else n.add(p.id);
                            return n;
                          })
                        }
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <span className="font-medium text-slate-900">{p.name}</span>
                      {p.categoryId ? <span className="block text-xs text-slate-500">{catName.get(p.categoryId)}</span> : null}
                      {p.kind === "service" && (setupOf(p.id).minutes != null || setupOf(p.id).uses.length) ? (
                        <span className="block text-xs text-slate-500">
                          {[
                            setupOf(p.id).minutes != null ? formatMinutes(setupOf(p.id).minutes!) : null,
                            setupOf(p.id).uses.length
                              ? `uses ${setupOf(p.id)
                                  .uses.map((u) => `${productById.get(u.consumableId)?.name ?? "an item"} × ${u.qty}`)
                                  .join(", ")}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      ) : null}
                      {!p.active ? <HmsPill tone="amber">Archived</HmsPill> : null}
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">{p.barcode ?? <span className="text-slate-400">none</span>}</td>
                    <td className="py-2 pr-3">{kindLabel(p.kind)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {p.kind === "consumable" ? "—" : formatMoney(p.sellPrice, currency)}
                      {p.kind !== "consumable" && p.unit !== "each" ? <span className="text-xs text-slate-500"> / {p.unit}</span> : null}
                    </td>
                    <td className="py-2 text-right">
                      {writable ? (
                        <span className="inline-flex gap-1">
                          <button
                            type="button"
                            className={hmsButton.quiet}
                            onClick={() => {
                              setFormError("");
                              setEditing({ id: p.id, draft: draftFrom(p, setupOf(p.id)) });
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                          >
                            <Pencil className="h-4 w-4" aria-hidden /> Edit
                          </button>
                          <button type="button" className={hmsButton.quiet} onClick={() => toggleActive(p)}>
                            {p.active ? <Archive className="h-4 w-4" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} {p.active ? "Archive" : "Restore"}
                          </button>
                        </span>
                      ) : null}
                    </td>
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
