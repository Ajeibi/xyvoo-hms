import { z } from "zod";
import type { OutletTemplate } from "@/lib/hms/outlet-keys";

/*
 * A point of sale's products: shapes, validation and the CSV import plan. Pure, so the screen, the routes and
 * the tests agree. Plan: docs/HMS_OUTLETS_PLAN.md (Phase 2).
 */

export type OutletProductKind = "stock" | "service" | "consumable";

export const PRODUCT_KINDS: { key: OutletProductKind; label: string; hint: string }[] = [
  { key: "stock", label: "Stock item", hint: "Sold and counted on the shelf (a book, a drink, a souvenir)." },
  { key: "service", label: "Service", hint: "Sold with no stock (1 hour browsing, printing a page, a wash)." },
  { key: "consumable", label: "Used up, not sold", hint: "Stock the outlet uses itself (paper, ink, detergent)." },
];

export const kindLabel = (kind: OutletProductKind) => PRODUCT_KINDS.find((k) => k.key === kind)?.label ?? kind;

/** What a new product defaults to: a shop mostly sells stock, a service outlet mostly sells services. */
export const defaultKindFor = (template: OutletTemplate): OutletProductKind => (template === "service" ? "service" : "stock");

export type OutletCategory = { id: string; name: string; sortOrder: number };

export type OutletProduct = {
  id: string;
  outletId: string;
  categoryId: string | null;
  name: string;
  sku: string | null;
  barcode: string | null;
  kind: OutletProductKind;
  unit: string;
  sellPrice: number;
  avgCost: number;
  taxable: boolean;
  reorderPoint: number | null;
  leadDays: number;
  safetyDays: number;
  active: boolean;
  updatedAt: string;
};

const BARCODE = /^[A-Za-z0-9.\-]{3,48}$/;

/** A barcode as stored: trimmed, spaces removed (scanners and people both add them), empty → null. */
export function normalizeBarcode(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const v = String(value).replace(/\s+/g, "");
  return v ? v : null;
}

const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim() || null : v ?? null), z.string().max(max).nullable());

const money = z.preprocess(
  (v) => (typeof v === "string" ? Number(v.replace(/[,\s₦]/g, "")) : v),
  z.number({ message: "Enter a number." }).finite().min(0, "Can't be below 0.").max(1_000_000_000),
);

export const ProductInputSchema = z.object({
  name: z.string().trim().min(1, "Give the product a name.").max(120),
  categoryId: z.string().uuid().nullable().optional(),
  sku: optionalText(48),
  barcode: z.preprocess(normalizeBarcode, z.string().regex(BARCODE, "A barcode is 3-48 letters, digits, dots or dashes.").nullable()),
  kind: z.enum(["stock", "service", "consumable"]),
  unit: z.string().trim().min(1).max(20).default("each"),
  sellPrice: money,
  avgCost: money.default(0),
  taxable: z.boolean().default(true),
  reorderPoint: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().min(0).nullable()),
  leadDays: z.coerce.number().int().min(0).max(365).default(3),
  safetyDays: z.coerce.number().int().min(0).max(365).default(2),
});

export type ProductInput = z.infer<typeof ProductInputSchema>;

// --- CSV import ---------------------------------------------------------------------------------------------

/** The columns of the import template and the export, with the plain-words header people see. */
export const PRODUCT_CSV_COLUMNS = [
  ["name", "Name"],
  ["barcode", "Barcode"],
  ["sku", "SKU"],
  ["category", "Category"],
  ["kind", "Kind"],
  ["unit", "Unit"],
  ["sell_price", "Price"],
  ["cost_price", "Cost price"],
  ["taxable", "Taxable"],
  ["reorder_point", "Reorder point"],
] as const;

type CsvKey = (typeof PRODUCT_CSV_COLUMNS)[number][0];

const HEADER_TO_KEY = new Map<string, CsvKey>(
  PRODUCT_CSV_COLUMNS.flatMap(([key, label]) => [
    [key, key],
    [label.toLowerCase(), key],
  ]),
);

const KIND_WORDS: Record<string, OutletProductKind> = {
  stock: "stock",
  "stock item": "stock",
  item: "stock",
  service: "service",
  consumable: "consumable",
  "used up, not sold": "consumable",
  "used up": "consumable",
};

const yes = (v: string) => !/^(no|n|false|0)$/i.test(v.trim());

/** The product fields a CSV column fills (category is handled on its own). */
export const CSV_FIELD: Partial<Record<CsvKey, keyof ProductInput>> = {
  name: "name",
  barcode: "barcode",
  sku: "sku",
  kind: "kind",
  unit: "unit",
  sell_price: "sellPrice",
  cost_price: "avgCost",
  taxable: "taxable",
  reorder_point: "reorderPoint",
};

/**
 * For an update: the product as it is, with only the fields the file actually filled in replaced. A column the
 * file leaves out, or an empty cell, keeps what the product already has (so a price-only sheet never wipes SKUs
 * or costs).
 */
export function mergeImportUpdate(current: ProductInput, incoming: ProductInput, provided: readonly (keyof ProductInput)[]): ProductInput {
  const out: ProductInput = { ...current };
  for (const field of provided) (out as Record<string, unknown>)[field] = incoming[field];
  return out;
}

export type ImportRowResult =
  | {
      row: number;
      action: "create" | "update";
      input: ProductInput;
      /** Fields this row filled in (non-empty cells); an update changes only these. */
      provided: (keyof ProductInput)[];
      categoryName: string | null;
      matchId: string | null;
      name: string;
    }
  | { row: number; action: "error"; name: string; error: string };

export type ImportPlan = {
  rows: ImportRowResult[];
  creates: number;
  updates: number;
  errors: number;
  newCategories: string[];
};

/**
 * Works out what an import will do before anything is saved. Each row is matched to an existing product by
 * barcode, then SKU; unmatched rows create a product. A barcode or SKU used twice in the file is an error on the
 * later row. Nothing here touches the database.
 */
export function planProductImport(
  rawRows: Record<string, unknown>[],
  existing: Pick<OutletProduct, "id" | "barcode" | "sku">[],
  categories: Pick<OutletCategory, "name">[],
  defaultKind: OutletProductKind,
): ImportPlan {
  const byBarcode = new Map(existing.filter((p) => p.barcode).map((p) => [p.barcode!, p.id]));
  const bySku = new Map(existing.filter((p) => p.sku).map((p) => [p.sku!.toLowerCase(), p.id]));
  const knownCategories = new Set(categories.map((c) => c.name.trim().toLowerCase()));
  const newCategories = new Map<string, string>();
  const seenBarcodes = new Set<string>();
  const seenSkus = new Set<string>();
  const rows: ImportRowResult[] = [];

  rawRows.forEach((raw, i) => {
    const row = i + 2; // the header is row 1 in a spreadsheet
    const get = (key: CsvKey) => {
      for (const [header, value] of Object.entries(raw)) {
        if (HEADER_TO_KEY.get(header.trim().toLowerCase()) === key) return value == null ? "" : String(value).trim();
      }
      return "";
    };
    const name = get("name");
    if (!name && Object.values(raw).every((v) => v == null || String(v).trim() === "")) return; // blank line
    const kindWord = get("kind").toLowerCase();
    const kind = kindWord ? KIND_WORDS[kindWord] : defaultKind;
    if (!kind) {
      rows.push({ row, action: "error", name, error: `Kind "${get("kind")}" isn't one of: stock, service, consumable.` });
      return;
    }
    const parsed = ProductInputSchema.safeParse({
      name,
      sku: get("sku"),
      barcode: get("barcode"),
      kind,
      unit: get("unit") || "each",
      sellPrice: get("sell_price") || "0",
      avgCost: get("cost_price") || "0",
      taxable: get("taxable") ? yes(get("taxable")) : true,
      reorderPoint: get("reorder_point"),
    });
    if (!parsed.success) {
      rows.push({ row, action: "error", name, error: parsed.error.issues[0]?.message ?? "Invalid row." });
      return;
    }
    const input = parsed.data;
    if (input.barcode && seenBarcodes.has(input.barcode)) {
      rows.push({ row, action: "error", name, error: `Barcode ${input.barcode} is used on an earlier row.` });
      return;
    }
    if (input.sku && seenSkus.has(input.sku.toLowerCase())) {
      rows.push({ row, action: "error", name, error: `SKU ${input.sku} is used on an earlier row.` });
      return;
    }
    if (input.barcode) seenBarcodes.add(input.barcode);
    if (input.sku) seenSkus.add(input.sku.toLowerCase());
    const matchId = (input.barcode && byBarcode.get(input.barcode)) || (input.sku && bySku.get(input.sku.toLowerCase())) || null;
    const categoryName = get("category") || null;
    if (categoryName && !knownCategories.has(categoryName.toLowerCase())) newCategories.set(categoryName.toLowerCase(), categoryName);
    const provided = (Object.keys(CSV_FIELD) as CsvKey[]).filter((k) => get(k) !== "").map((k) => CSV_FIELD[k]!);
    rows.push({ row, action: matchId ? "update" : "create", input, provided, categoryName, matchId, name: input.name });
  });

  return {
    rows,
    creates: rows.filter((r) => r.action === "create").length,
    updates: rows.filter((r) => r.action === "update").length,
    errors: rows.filter((r) => r.action === "error").length,
    newCategories: [...newCategories.values()],
  };
}

/** One CSV line per product, in the template's columns (for export and the empty template). */
export function productsToCsvRows(products: OutletProduct[], categories: OutletCategory[]): string[][] {
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const header = PRODUCT_CSV_COLUMNS.map(([, label]) => label);
  const lines = products.map((p) => [
    p.name,
    p.barcode ?? "",
    p.sku ?? "",
    p.categoryId ? (catName.get(p.categoryId) ?? "") : "",
    p.kind,
    p.unit,
    String(p.sellPrice),
    String(p.avgCost),
    p.taxable ? "yes" : "no",
    p.reorderPoint == null ? "" : String(p.reorderPoint),
  ]);
  return [header, ...lines];
}
