import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { postingDate } from "@/lib/hms/business-date";
import { sendAlert } from "@/lib/hms/alerts";
import { loadStock } from "@/lib/hms/outlet-stock";
import { loadOutlet, type OutletRow } from "@/lib/hms/outlets";
import { outletKey } from "@/lib/hms/outlet-keys";
import {
  DEFAULT_COVER_WINDOW,
  computeCover,
  isCoverWindow,
  suggestedOrders,
  usageOf,
  windowStart,
  type CoverInput,
  type CoverRow,
  type CoverWindow,
} from "@/lib/hms/outlet-cover-rules";

/*
 * Days of cover and reorder for a point of sale (outlets plan 4.5, Phase 7): gathers what the pure maths in
 * outlet-cover-rules.ts needs, and raises the low-stock alert. Callers have already checked the person holds the
 * outlet. Works before migration 20270105100000 has run (the window is then 14 days and can't be changed).
 */

type Svc = SupabaseClient;
const num = (v: unknown) => (v == null ? 0 : Number(v));

export type CoverReport = {
  window: CoverWindow;
  windowSaved: boolean;
  today: string;
  from: string;
  openDays: number;
  rows: CoverRow[];
  orders: ReturnType<typeof suggestedOrders>;
};

async function readWindow(service: Svc, tenantId: string, outletId: string): Promise<{ window: CoverWindow; saved: boolean }> {
  const { data, error } = await service.schema("hotel").from("outlets").select("cover_window_days").eq("tenant_id", tenantId).eq("id", outletId).maybeSingle();
  if (error) return { window: DEFAULT_COVER_WINDOW, saved: false };
  const w = num(data?.cover_window_days);
  return { window: isCoverWindow(w) ? w : DEFAULT_COVER_WINDOW, saved: true };
}

export async function saveCoverWindow(service: Svc, tenantId: string, outletId: string, window: CoverWindow): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await service.schema("hotel").from("outlets").update({ cover_window_days: window }).eq("tenant_id", tenantId).eq("id", outletId);
  if (error) {
    return { ok: false, error: /cover_window_days/.test(error.message) ? "Days of cover isn't switched on yet. The database update (20270105100000) hasn't been run." : error.message };
  }
  return { ok: true };
}

/** Units on orders that haven't arrived: own orders, and hotel-purchasing requests not yet received (Phase 6). */
async function onOrderByProduct(service: Svc, tenantId: string, outletId: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const add = (id: string, qty: number) => out.set(id, (out.get(id) ?? 0) + qty);
  const [own, requests] = await Promise.all([
    service.schema("hotel").from("outlet_purchases").select("id, outlet_purchase_lines(product_id, qty_ordered)").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("status", "ordered").limit(500),
    service
      .schema("hotel")
      .from("outlet_purchase_requests")
      .select("id, status, purchase_orders(status), outlet_purchase_request_lines(product_id, qty)")
      .eq("tenant_id", tenantId)
      .eq("outlet_id", outletId)
      .in("status", ["submitted", "ordered"])
      .limit(500),
  ]);
  for (const p of own.data ?? []) for (const l of (p.outlet_purchase_lines ?? []) as { product_id: string; qty_ordered: number }[]) add(String(l.product_id), num(l.qty_ordered));
  // Before the hotel-purchasing update the table is missing: no requests then.
  if (!requests.error) {
    for (const r of requests.data ?? []) {
      const po = (Array.isArray(r.purchase_orders) ? r.purchase_orders[0] : r.purchase_orders) as { status?: string } | null;
      if (po?.status === "received" || po?.status === "cancelled" || po?.status === "closed") continue;
      for (const l of (r.outlet_purchase_request_lines ?? []) as { product_id: string; qty: number }[]) add(String(l.product_id), num(l.qty));
    }
  }
  return out;
}

/** The supplier and price each product last arrived from (own-supplier deliveries, newest first). */
async function lastSupplierByProduct(service: Svc, tenantId: string, outletId: string) {
  const { data } = await service
    .schema("hotel")
    .from("outlet_purchases")
    .select("supplier_id, received_at, outlet_purchase_lines(product_id, qty_received, unit_cost)")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("status", "received")
    .order("received_at", { ascending: false })
    .limit(200);
  const out = new Map<string, { supplierId: string | null; cost: number }>();
  for (const p of data ?? []) {
    for (const l of (p.outlet_purchase_lines ?? []) as { product_id: string; qty_received: number | null; unit_cost: number }[]) {
      if (num(l.qty_received) <= 0 || out.has(String(l.product_id))) continue;
      out.set(String(l.product_id), { supplierId: (p.supplier_id as string | null) ?? null, cost: num(l.unit_cost) });
    }
  }
  return out;
}

/** Days of cover, reorder points and suggested orders for every active stock and used-up product. */
export async function loadCover(service: Svc, tenantId: string, outlet: Pick<OutletRow, "id">): Promise<CoverReport> {
  const [{ window, saved }, today] = await Promise.all([readWindow(service, tenantId, outlet.id), postingDate(service, tenantId)]);
  const from = windowStart(today, window);
  const db = service.schema("hotel");
  const [stock, products, moves, earlier, shifts, onOrder, lastSupplier] = await Promise.all([
    loadStock(service, tenantId, outlet.id),
    db.from("outlet_products").select("id, lead_days, safety_days").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).in("kind", ["stock", "consumable"]).limit(5000),
    db
      .from("outlet_stock_movements")
      .select("product_id, qty, type")
      .eq("tenant_id", tenantId)
      .eq("outlet_id", outlet.id)
      .in("type", ["sale", "refund", "waste"])
      .gte("business_date", from)
      .lte("business_date", today)
      .limit(50000),
    db.from("outlet_stock_movements").select("product_id").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).lt("business_date", from).limit(20000),
    db.from("outlet_shifts").select("business_date").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).gte("business_date", from).lte("business_date", today).limit(5000),
    onOrderByProduct(service, tenantId, outlet.id),
    lastSupplierByProduct(service, tenantId, outlet.id),
  ]);
  const days = new Map((products.data ?? []).map((p) => [String(p.id), { lead: num(p.lead_days ?? 3), safety: num(p.safety_days ?? 2) }]));
  const kindOf = new Map(stock.map((s) => [s.productId, s.kind]));
  const used = new Map<string, number>();
  for (const m of moves.data ?? []) {
    const id = String(m.product_id);
    const kind = kindOf.get(id);
    if (kind) used.set(id, (used.get(id) ?? 0) + usageOf(kind, String(m.type), num(m.qty)));
  }
  const stockedBefore = new Set((earlier.data ?? []).map((m) => String(m.product_id)));
  // Days the outlet traded: days with a shift. A place with no shifts yet (only used-up stock) counts every day.
  const shiftDays = new Set((shifts.data ?? []).map((s) => String(s.business_date))).size;
  const openDays = shiftDays || window;

  const rows = stock
    .filter((s) => s.active)
    .map((s) => {
      const d = days.get(s.productId) ?? { lead: 3, safety: 2 };
      const last = lastSupplier.get(s.productId);
      const input: CoverInput = {
        productId: s.productId,
        name: s.name,
        kind: s.kind,
        unit: s.unit,
        onHand: s.onHand,
        avgCost: s.avgCost,
        fixedReorderPoint: s.reorderPoint,
        leadDays: d.lead,
        safetyDays: d.safety,
        used: Math.round((used.get(s.productId) ?? 0) * 1000) / 1000,
        onOrder: onOrder.get(s.productId) ?? 0,
        stockedBeforeWindow: stockedBefore.has(s.productId),
        lastSupplierId: last?.supplierId ?? null,
        lastCost: last?.cost ?? null,
      };
      return computeCover(input, { openDays, windowDays: window, today });
    });
  return { window, windowSaved: saved, today, from, openDays, rows, orders: suggestedOrders(rows) };
}

/** Reorder point per product (fixed, or worked out from use); for the Stock page's "Running low". */
export async function effectiveReorderPoints(service: Svc, tenantId: string, outletId: string): Promise<Map<string, number | null>> {
  try {
    const report = await loadCover(service, tenantId, { id: outletId });
    return new Map(report.rows.map((r) => [r.productId, r.reorderPoint]));
  } catch {
    return new Map();
  }
}

// --- low-stock alert ------------------------------------------------------------------------------------------

export const LOW_STOCK_ALERT = "outlet_low_stock";

/**
 * Tells the outlet's HOD (and anyone who sees every alert) about products that are at or below their reorder
 * point. A product is named again only after 24 hours, so a busy till doesn't send one alert per sale.
 */
export async function checkOutletLowStock(service: Svc, tenantId: string, outletId: string): Promise<string[]> {
  const outlet = await loadOutlet(tenantId, outletId, service);
  if (!outlet || outlet.template === "fnb") return [];
  const report = await loadCover(service, tenantId, outlet);
  const low = report.rows.filter((r) => r.below || (r.onHand <= 0 && r.status === "out"));
  if (!low.length) return [];
  const since = new Date(Date.now() - 24 * 3600000).toISOString();
  const { data: recent } = await service
    .schema("hotel")
    .from("notifications")
    .select("metadata")
    .eq("tenant_id", tenantId)
    .eq("type", LOW_STOCK_ALERT)
    .eq("entity_id", outletId)
    .gte("created_at", since)
    .limit(200);
  const told = new Set((recent ?? []).flatMap((n) => ((n.metadata as { product_ids?: string[] } | null)?.product_ids ?? []) as string[]));
  const fresh = low.filter((r) => !told.has(r.productId));
  if (!fresh.length) return [];
  const out = fresh.filter((r) => r.onHand <= 0);
  const names = fresh.slice(0, 5).map((r) => (r.onHand <= 0 ? `${r.name} (out)` : `${r.name} (${r.onHand} left)`));
  const more = fresh.length > 5 ? ` and ${fresh.length - 5} more` : "";
  await sendAlert({
    tenantId,
    type: LOW_STOCK_ALERT,
    title: `${outlet.name}: ${fresh.length} item${fresh.length === 1 ? "" : "s"} to reorder`,
    body: `${names.join(", ")}${more}. Open Reorder for a ready order.`,
    severity: out.length ? "critical" : "warning",
    entityType: "outlet",
    entityId: outletId,
    department: outletKey(outletId),
    metadata: { outlet_id: outletId, product_ids: fresh.map((r) => r.productId) },
  });
  return fresh.map((r) => r.productId);
}

/** Runs the low-stock check after the response is sent (sales stay fast). Never throws. */
export function checkOutletLowStockSoon(service: Svc, tenantId: string, outletId: string): void {
  const run = () => checkOutletLowStock(service, tenantId, outletId).catch((e) => console.warn("[outlet low stock]", e));
  try {
    after(run);
  } catch {
    void run();
  }
}
