import type { SupabaseClient } from "@supabase/supabase-js";
import { addDaysToDate } from "@/lib/hms/business-date";
import { loadCover, type CoverReport } from "@/lib/hms/outlet-cover";
import { listCounts, loadStock } from "@/lib/hms/outlet-stock";
import { loadOutlets, type OutletRow } from "@/lib/hms/outlets";
import { balanceTotals, type BalanceDirection } from "@/lib/hms/outlet-accounting-rules";
import {
  fbMethod,
  movementReport,
  salesReport,
  stockValue,
  type OutletDayRow,
  type ReportMovement,
  type ReportSale,
  type ReportShift,
  type SalesReport,
} from "@/lib/hms/outlet-report-rules";
import type { MovementType, StockCount, StockRow } from "@/lib/hms/outlet-stock-rules";

/*
 * Loads what the Reports page, the dashboard tiles and the night audit show for points of sale (outlets plan,
 * Phase 10). Callers have already checked the person may see the outlet. Shop / service outlets read their own
 * till and stock tables; Bar / food outlets read the orders of their F&B outlet (closed that UTC day, as the
 * F&B dashboard counts them).
 */

type Svc = SupabaseClient;
const num = (v: unknown) => (v == null ? 0 : Number(v) || 0);

// --- shop / service ---------------------------------------------------------------------------------------------

async function retailSales(service: Svc, tenantId: string, outletIds: string[], from: string, to: string) {
  const out: (ReportSale & { outletId: string })[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await service
      .schema("hotel")
      .from("outlet_sales")
      .select(
        "id, outlet_id, shift_id, status, subtotal, discount, total, cost_total, sold_by_name, business_date, outlet_sale_lines(product_id, name, qty, line_total, unit_cost), outlet_sale_payments(method, amount)",
      )
      .eq("tenant_id", tenantId)
      .in("outlet_id", outletIds)
      .gte("business_date", from)
      .lte("business_date", to)
      .order("created_at", { ascending: true })
      .range(start, start + 999);
    if (error) break;
    for (const s of data ?? []) {
      out.push({
        id: String(s.id),
        outletId: String(s.outlet_id),
        shiftId: (s.shift_id as string | null) ?? null,
        status: s.status === "voided" ? "voided" : "completed",
        subtotal: num(s.subtotal),
        discount: num(s.discount),
        total: num(s.total),
        costTotal: num(s.cost_total),
        soldByName: (s.sold_by_name as string | null) ?? null,
        businessDate: String(s.business_date),
        lines: ((s.outlet_sale_lines ?? []) as Record<string, unknown>[]).map((l) => ({
          productId: String(l.product_id),
          name: String(l.name),
          qty: num(l.qty),
          lineTotal: num(l.line_total),
          unitCost: num(l.unit_cost),
        })),
        payments: ((s.outlet_sale_payments ?? []) as Record<string, unknown>[]).map((p) => ({ method: String(p.method), amount: num(p.amount) })),
      });
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function retailShifts(service: Svc, tenantId: string, outletId: string, from: string, to: string): Promise<ReportShift[]> {
  const { data } = await service
    .schema("hotel")
    .from("outlet_shifts")
    .select("id, status, opened_at, opened_by_name, closed_at, over_short, business_date")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .gte("business_date", from)
    .lte("business_date", to)
    .order("opened_at", { ascending: false })
    .limit(500);
  return (data ?? []).map((s) => ({
    id: String(s.id),
    status: s.status === "open" ? "open" : "closed",
    openedAt: String(s.opened_at),
    openedByName: (s.opened_by_name as string | null) ?? null,
    closedAt: (s.closed_at as string | null) ?? null,
    overShort: s.over_short == null ? null : num(s.over_short),
  }));
}

async function retailMovements(service: Svc, tenantId: string, outletId: string, from: string, to: string): Promise<ReportMovement[]> {
  const out: ReportMovement[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await service
      .schema("hotel")
      .from("outlet_stock_movements")
      .select("product_id, type, qty, unit_cost")
      .eq("tenant_id", tenantId)
      .eq("outlet_id", outletId)
      .gte("business_date", from)
      .lte("business_date", to)
      .order("created_at", { ascending: true })
      .range(start, start + 999);
    if (error) break;
    for (const m of data ?? []) out.push({ productId: String(m.product_id), type: m.type as MovementType, qty: num(m.qty), unitCost: num(m.unit_cost) });
    if (!data || data.length < 1000) break;
  }
  return out;
}

export type CountVarianceRow = {
  id: string;
  approvedAt: string;
  approvedByName: string | null;
  scope: string | null;
  varianceValue: number;
  lines: { productId: string; name: string; expected: number; counted: number; diff: number; value: number }[];
};

export type RetailReport = {
  kind: "retail";
  from: string;
  to: string;
  sales: SalesReport;
  stock: { value: number; products: number; belowZero: number; rows: StockRow[] };
  movement: ReturnType<typeof movementReport>;
  counts: CountVarianceRow[];
  cover: CoverReport | null;
};

function countRows(counts: StockCount[], names: ReadonlyMap<string, string>, from: string, to: string): CountVarianceRow[] {
  return counts
    .filter((c) => c.status === "approved" && c.approvedAt && c.approvedAt.slice(0, 10) >= from && c.approvedAt.slice(0, 10) <= to)
    .map((c) => ({
      id: c.id,
      approvedAt: c.approvedAt!,
      approvedByName: c.approvedByName,
      scope: c.scope,
      varianceValue: num(c.varianceValue),
      lines: c.lines
        .filter((l) => l.counted != null && l.counted !== l.expected)
        .map((l) => ({
          productId: l.productId,
          name: names.get(l.productId) ?? "Removed product",
          expected: l.expected,
          counted: l.counted!,
          diff: Math.round((l.counted! - l.expected) * 1000) / 1000,
          value: Math.round((l.counted! - l.expected) * l.unitCost * 100) / 100,
        })),
    }));
}

/** Sales, stock value and movement, count variance and days of cover of a shop / service outlet for a period. */
export async function loadRetailReport(service: Svc, tenantId: string, outlet: Pick<OutletRow, "id">, from: string, to: string): Promise<RetailReport> {
  const [sales, shifts, stock, moves, counts, cover] = await Promise.all([
    retailSales(service, tenantId, [outlet.id], from, to),
    retailShifts(service, tenantId, outlet.id, from, to),
    loadStock(service, tenantId, outlet.id),
    retailMovements(service, tenantId, outlet.id, from, to),
    listCounts(service, tenantId, outlet.id, 200),
    loadCover(service, tenantId, outlet).catch(() => null),
  ]);
  // Shifts that had sales in the period but opened before it (a shift over midnight) still get a row.
  const known = new Set(shifts.map((s) => s.id));
  const missing = [...new Set(sales.map((s) => s.shiftId).filter((id): id is string => Boolean(id) && !known.has(id!)))];
  if (missing.length) {
    const { data } = await service.schema("hotel").from("outlet_shifts").select("id, status, opened_at, opened_by_name, closed_at, over_short").in("id", missing);
    for (const s of data ?? [])
      shifts.push({ id: String(s.id), status: s.status === "open" ? "open" : "closed", openedAt: String(s.opened_at), openedByName: (s.opened_by_name as string | null) ?? null, closedAt: (s.closed_at as string | null) ?? null, overShort: s.over_short == null ? null : num(s.over_short) });
  }
  const products = new Map(stock.map((r) => [r.productId, { name: r.name, unit: r.unit }]));
  const active = stock.filter((r) => r.active || r.onHand !== 0);
  return {
    kind: "retail",
    from,
    to,
    sales: salesReport(sales, shifts),
    stock: { value: stockValue(active), products: active.length, belowZero: active.filter((r) => r.onHand < 0).length, rows: active },
    movement: movementReport(moves, products),
    counts: countRows(counts, new Map(stock.map((r) => [r.productId, r.name])), from, to),
    cover,
  };
}

// --- Bar / food (its F&B outlet) --------------------------------------------------------------------------------

type FbOrder = { id: string; outletId: string; status: string; subtotal: number; closedAt: string | null; voidedAt: string | null; placedBy: string | null; settlement: string | null };

async function fbOrders(service: Svc, tenantId: string, fbOutletIds: string[], from: string, to: string): Promise<FbOrder[]> {
  if (!fbOutletIds.length) return [];
  const start = `${from}T00:00:00Z`;
  const end = `${addDaysToDate(to, 1)}T00:00:00Z`;
  const read = (column: "closed_at" | "voided_at", status: string) =>
    service
      .schema("hotel")
      .from("fb_orders")
      .select("id, outlet_id, status, subtotal, closed_at, voided_at, placed_by, settlement_method")
      .eq("tenant_id", tenantId)
      .in("outlet_id", fbOutletIds)
      .eq("status", status)
      .gte(column, start)
      .lt(column, end)
      .limit(10000);
  const [closed, voided] = await Promise.all([read("closed_at", "closed"), read("voided_at", "voided")]);
  return [...(closed.data ?? []), ...(voided.data ?? [])].map((o) => ({
    id: String(o.id),
    outletId: String(o.outlet_id),
    status: String(o.status),
    subtotal: num(o.subtotal),
    closedAt: (o.closed_at as string | null) ?? null,
    voidedAt: (o.voided_at as string | null) ?? null,
    placedBy: (o.placed_by as string | null) ?? null,
    settlement: (o.settlement_method as string | null) ?? null,
  }));
}

async function chunked<T>(ids: string[], read: (slice: string[]) => PromiseLike<{ data: T[] | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) out.push(...((await read(ids.slice(i, i + 200))).data ?? []));
  return out;
}

async function staffNames(service: Svc, tenantId: string, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data } = await service.schema("hotel").from("profiles").select("user_id, contact_name").eq("tenant_id", tenantId).in("user_id", unique);
  return new Map((data ?? []).map((p) => [String(p.user_id), String(p.contact_name ?? "Staff")]));
}

/** F&B orders mapped into report sales: lines from the order's items (voided items left out), payments as recorded. */
async function fbReportSales(service: Svc, tenantId: string, orders: FbOrder[]) {
  const ids = orders.map((o) => o.id);
  const [items, payments] = await Promise.all([
    chunked(ids, (slice) =>
      service.schema("hotel").from("fb_order_items").select("order_id, menu_item_id, name_snapshot, price_snapshot, quantity, kitchen_status").eq("tenant_id", tenantId).in("order_id", slice),
    ),
    chunked(ids, (slice) => service.schema("hotel").from("fb_order_payments").select("order_id, method, amount, taken_by, cash_session_id").eq("tenant_id", tenantId).in("order_id", slice)),
  ]);
  const names = await staffNames(service, tenantId, [
    ...(payments as Record<string, unknown>[]).map((p) => p.taken_by as string),
    ...orders.map((o) => o.placedBy ?? ""),
  ]);
  const byOrder = <T extends Record<string, unknown>>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(String(r.order_id), [...(m.get(String(r.order_id)) ?? []), r]);
    return m;
  };
  const itemsOf = byOrder(items as Record<string, unknown>[]);
  const paysOf = byOrder(payments as Record<string, unknown>[]);
  const sessionIds = new Set<string>();
  const sales: (ReportSale & { outletId: string })[] = orders.map((o) => {
    const pays = paysOf.get(o.id) ?? [];
    const session = (pays.find((p) => p.cash_session_id)?.cash_session_id as string | undefined) ?? null;
    if (session) sessionIds.add(session);
    const takenBy = (pays[0]?.taken_by as string | undefined) ?? o.placedBy ?? null;
    const recorded = pays.map((p) => ({ method: fbMethod(p.method as string), amount: num(p.amount) }));
    return {
      id: o.id,
      outletId: o.outletId,
      shiftId: session,
      status: o.status === "voided" ? "voided" : "completed",
      subtotal: o.subtotal,
      discount: 0,
      total: o.subtotal,
      costTotal: 0,
      soldByName: takenBy ? (names.get(takenBy) ?? "Staff") : null,
      businessDate: (o.closedAt ?? o.voidedAt ?? "").slice(0, 10),
      lines: (itemsOf.get(o.id) ?? [])
        .filter((i) => i.kitchen_status !== "voided")
        .map((i) => ({
          productId: String(i.menu_item_id ?? i.name_snapshot),
          name: String(i.name_snapshot),
          qty: num(i.quantity),
          lineTotal: num(i.price_snapshot) * num(i.quantity),
          unitCost: 0,
        })),
      // An order closed to the room before payments were kept per order still counts by its settlement.
      payments: recorded.length ? recorded : o.status === "closed" ? [{ method: fbMethod(o.settlement), amount: o.subtotal }] : [],
    };
  });
  return { sales, sessionIds: [...sessionIds] };
}

export type FnbReport = { kind: "fnb"; from: string; to: string; sales: SalesReport };

/** Sales of a Bar / food outlet for a period, from its F&B outlet's orders and tills. */
export async function loadFnbReport(service: Svc, tenantId: string, outlet: Pick<OutletRow, "fbOutletId">, from: string, to: string): Promise<FnbReport> {
  const orders = outlet.fbOutletId ? await fbOrders(service, tenantId, [outlet.fbOutletId], from, to) : [];
  const { sales, sessionIds } = await fbReportSales(service, tenantId, orders);
  let shifts: ReportShift[] = [];
  if (sessionIds.length) {
    const { data } = await service.schema("hotel").from("fb_cash_sessions").select("id, status, opened_at, opened_by, closed_at, variance").eq("tenant_id", tenantId).in("id", sessionIds);
    const names = await staffNames(service, tenantId, (data ?? []).map((s) => String(s.opened_by ?? "")));
    shifts = (data ?? []).map((s) => ({
      id: String(s.id),
      status: s.status === "open" ? "open" : "closed",
      openedAt: String(s.opened_at),
      openedByName: s.opened_by ? (names.get(String(s.opened_by)) ?? null) : null,
      closedAt: (s.closed_at as string | null) ?? null,
      overShort: s.variance == null ? null : num(s.variance),
    }));
  }
  return { kind: "fnb", from, to, sales: salesReport(sales, shifts) };
}

// --- one day across every point of sale --------------------------------------------------------------------------

async function booksBefore(service: Svc, tenantId: string): Promise<Map<string, string | null>> {
  // books_mode_before arrives with the accounting update; without it every outlet uses its current books.
  const { data, error } = await service.schema("hotel").from("outlets").select("id, books_mode_before").eq("tenant_id", tenantId);
  if (error) return new Map();
  return new Map((data ?? []).map((o) => [String(o.id), (o.books_mode_before as string | null) ?? null]));
}

/** Each point of sale's sales on one day (business date for shops, UTC day for Bar / food), for the dashboard and night audit. */
export async function loadOutletsDay(service: Svc, tenantId: string, date: string, outlets?: OutletRow[]): Promise<OutletDayRow[]> {
  const all = outlets ?? (await loadOutlets(tenantId, service));
  if (!all.length) return [];
  const shops = all.filter((o) => o.template !== "fnb");
  const bars = all.filter((o) => o.template === "fnb" && o.fbOutletId);
  const [shopSales, openShifts, barOrders, before, fbOpen] = await Promise.all([
    shops.length ? retailSales(service, tenantId, shops.map((o) => o.id), date, date) : Promise.resolve([]),
    shops.length
      ? service.schema("hotel").from("outlet_shifts").select("outlet_id").eq("tenant_id", tenantId).eq("status", "open").in("outlet_id", shops.map((o) => o.id)).then((r) => r.data ?? [])
      : Promise.resolve([]),
    fbOrders(service, tenantId, bars.map((o) => o.fbOutletId!), date, date),
    booksBefore(service, tenantId),
    bars.length
      ? service.schema("hotel").from("fb_cash_sessions").select("outlet_id").eq("tenant_id", tenantId).eq("status", "open").in("outlet_id", bars.map((o) => o.fbOutletId!)).then((r) => r.data ?? [])
      : Promise.resolve([]),
  ]);
  const barSales = barOrders.length ? (await fbReportSales(service, tenantId, barOrders)).sales : [];
  const openShop = new Set(openShifts.map((s) => String(s.outlet_id)));
  const openBar = new Set(fbOpen.map((s) => String(s.outlet_id)));

  return all.map((o) => {
    const mine =
      o.template === "fnb"
        ? barSales.filter((s) => s.outletId === o.fbOutletId && s.status === "completed")
        : shopSales.filter((s) => s.outletId === o.id && s.status === "completed");
    const byMethod: Record<string, number> = {};
    for (const s of mine) for (const p of s.payments) byMethod[p.method] = Math.round(((byMethod[p.method] ?? 0) + p.amount) * 100) / 100;
    const prior = before.get(o.id);
    const books = o.booksModeFrom && prior && date < o.booksModeFrom ? (prior === "separate" ? "separate" : "hotel") : o.booksMode;
    return {
      outletId: o.id,
      name: o.name,
      template: o.template,
      status: o.status,
      books,
      sales: mine.length,
      total: Math.round(mine.reduce((t, s) => t + s.total, 0) * 100) / 100,
      byMethod,
      shiftOpen: o.template === "fnb" ? Boolean(o.fbOutletId && openBar.has(o.fbOutletId)) : openShop.has(o.id),
    };
  });
}

// --- the hotel balance of every separate-books outlet ---------------------------------------------------------

export type HotelBalanceRow = {
  outletId: string;
  name: string;
  booksMode: "hotel" | "separate";
  hotelOwesOutlet: number;
  outletOwesHotel: number;
  net: number;
  entries: number;
  lastDate: string | null;
};

/** For Accounts: what the hotel and each separate-books outlet owe each other (outlets with any balance history). */
export async function loadHotelBalances(service: Svc, tenantId: string): Promise<HotelBalanceRow[] | null> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_hotel_balance_entries")
    .select("outlet_id, entry_date, direction, amount, is_reversal")
    .eq("tenant_id", tenantId)
    .order("entry_date", { ascending: true })
    .limit(50000);
  if (error) return null;
  const outlets = await loadOutlets(tenantId, service);
  const grouped = new Map<string, { direction: BalanceDirection; amount: number; isReversal: boolean; date: string }[]>();
  for (const e of data ?? []) {
    const id = String(e.outlet_id);
    grouped.set(id, [...(grouped.get(id) ?? []), { direction: e.direction as BalanceDirection, amount: num(e.amount), isReversal: Boolean(e.is_reversal), date: String(e.entry_date) }]);
  }
  return outlets
    .filter((o) => o.booksMode === "separate" || grouped.has(o.id))
    .map((o) => {
      const list = grouped.get(o.id) ?? [];
      const t = balanceTotals(list);
      return { outletId: o.id, name: o.name, booksMode: o.booksMode, ...t, entries: list.length, lastDate: list.at(-1)?.date ?? null };
    });
}

