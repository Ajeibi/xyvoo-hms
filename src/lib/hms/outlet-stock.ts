import type { SupabaseClient } from "@supabase/supabase-js";
import { postingDate } from "@/lib/hms/business-date";
import { bookOutletEventsSoon } from "@/lib/hms/outlet-accounting";
import { checkOutletLowStockSoon } from "@/lib/hms/outlet-cover";
import {
  stockErrorMessage,
  type CountLine,
  type MovementType,
  type Purchase,
  type PurchaseLine,
  type StockCount,
  type StockMovement,
  type StockRow,
  type Supplier,
} from "@/lib/hms/outlet-stock-rules";

/*
 * A point of sale's stock (migration 20261229120000). Every change to what is on the shelf goes through the
 * database functions outlet_stock_move / outlet_receive_purchase / outlet_approve_count, which lock the stock
 * row so nothing is lost when two people work at once. Callers have already checked the person holds the outlet.
 */

export type Actor = { userId: string; name: string };
type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

const fail = (error: { message?: string } | null, status = 400): { ok: false; error: string; status: number } => ({
  ok: false,
  error: stockErrorMessage(error?.message),
  status,
});

const num = (v: unknown) => (v == null ? 0 : Number(v));

export async function stockAvailable(service: SupabaseClient): Promise<boolean> {
  const { error } = await service.schema("hotel").from("outlet_stock").select("product_id", { head: true, count: "exact" }).limit(1);
  return !error || !/does not exist|could not find|PGRST205|42P01/i.test(`${error.code} ${error.message}`);
}

// --- on hand -------------------------------------------------------------------------------------------------

/** Every stock and used-up product of the outlet with what is on the shelf (archived ones included, marked). */
export async function loadStock(service: SupabaseClient, tenantId: string, outletId: string): Promise<StockRow[]> {
  const [products, stock, moved] = await Promise.all([
    service
      .schema("hotel")
      .from("outlet_products")
      .select("id, name, barcode, kind, unit, category_id, avg_cost, reorder_point, active")
      .eq("tenant_id", tenantId)
      .eq("outlet_id", outletId)
      .in("kind", ["stock", "consumable"])
      .order("name")
      .limit(5000),
    service.schema("hotel").from("outlet_stock").select("product_id, on_hand").eq("tenant_id", tenantId).eq("outlet_id", outletId).limit(5000),
    service.schema("hotel").from("outlet_stock_movements").select("product_id").eq("tenant_id", tenantId).eq("outlet_id", outletId).limit(20000),
  ]);
  const onHand = new Map((stock.data ?? []).map((r) => [String(r.product_id), num(r.on_hand)]));
  const withMoves = new Set((moved.data ?? []).map((r) => String(r.product_id)));
  return (products.data ?? []).map((p) => ({
    productId: String(p.id),
    name: String(p.name),
    barcode: (p.barcode as string | null) ?? null,
    kind: p.kind as "stock" | "consumable",
    unit: String(p.unit ?? "each"),
    categoryId: (p.category_id as string | null) ?? null,
    onHand: onHand.get(String(p.id)) ?? 0,
    avgCost: num(p.avg_cost),
    reorderPoint: p.reorder_point == null ? null : num(p.reorder_point),
    active: p.active !== false,
    hasMovements: withMoves.has(String(p.id)),
  }));
}

export async function loadMovements(service: SupabaseClient, tenantId: string, outletId: string, productId?: string, limit = 200): Promise<StockMovement[]> {
  let q = service
    .schema("hotel")
    .from("outlet_stock_movements")
    .select("id, product_id, qty, type, unit_cost, on_hand_after, note, actor_name, business_date, created_at")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (productId) q = q.eq("product_id", productId);
  const { data } = await q;
  return (data ?? []).map((m) => ({
    id: String(m.id),
    productId: String(m.product_id),
    qty: num(m.qty),
    type: m.type as MovementType,
    unitCost: num(m.unit_cost),
    onHandAfter: num(m.on_hand_after),
    note: (m.note as string | null) ?? null,
    actorName: (m.actor_name as string | null) ?? null,
    businessDate: String(m.business_date),
    createdAt: String(m.created_at),
  }));
}

async function move(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  type: MovementType,
  lines: { product_id: string; qty: number; unit_cost?: number; note?: string }[],
  actor: Actor,
  opts: { refType?: string; refId?: string; note?: string; allowNegative?: boolean } = {},
): Promise<Result<number>> {
  const { data, error } = await service.schema("hotel").rpc("outlet_stock_move", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_type: type,
    p_lines: lines,
    p_ref_type: opts.refType ?? null,
    p_ref_id: opts.refId ?? null,
    p_note: opts.note ?? null,
    p_actor: actor.userId,
    p_actor_name: actor.name,
    p_business_date: await postingDate(service, tenantId),
    p_allow_negative: opts.allowNegative ?? false,
  });
  if (error) return fail(error, /SHORT|EXISTS/.test(error.message) ? 409 : 400);
  if (type === "opening" || type === "waste") await bookOutletEventsSoon(service, tenantId, outletId, actor);
  if (type === "waste") checkOutletLowStockSoon(service, tenantId, outletId);
  return { ok: true, value: Number(data ?? 0) };
}

/** Opening stock for products that have none recorded yet (sets their starting cost too). */
export function recordOpeningStock(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, lines: { productId: string; qty: number; unitCost: number }[]) {
  return move(service, tenantId, outletId, "opening", lines.map((l) => ({ product_id: l.productId, qty: l.qty, unit_cost: l.unitCost })), actor, { note: "Opening stock" });
}

/** Takes broken, expired or used-up stock off the shelf. Can't take more than is there. */
export function recordWaste(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, productId: string, qty: number, reason: string) {
  return move(service, tenantId, outletId, "waste", [{ product_id: productId, qty: -qty, note: reason }], actor, { note: reason });
}

// --- suppliers -----------------------------------------------------------------------------------------------

const toSupplier = (r: Record<string, unknown>): Supplier => ({
  id: String(r.id),
  name: String(r.name),
  phone: (r.phone as string | null) ?? null,
  email: (r.email as string | null) ?? null,
  notes: (r.notes as string | null) ?? null,
  active: r.active !== false,
});

export async function listSuppliers(service: SupabaseClient, tenantId: string, outletId: string): Promise<Supplier[]> {
  const { data } = await service.schema("hotel").from("outlet_suppliers").select("id, name, phone, email, notes, active").eq("tenant_id", tenantId).eq("outlet_id", outletId).order("name");
  return (data ?? []).map((r) => toSupplier(r as Record<string, unknown>));
}

export async function saveSupplier(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  input: { name: string; phone: string | null; email: string | null; notes: string | null },
  supplierId?: string,
): Promise<Result<Supplier>> {
  const q = supplierId
    ? service.schema("hotel").from("outlet_suppliers").update(input).eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", supplierId)
    : service.schema("hotel").from("outlet_suppliers").insert({ tenant_id: tenantId, outlet_id: outletId, ...input });
  const { data, error } = await q.select("id, name, phone, email, notes, active").maybeSingle();
  if (error) return error.code === "23505" ? { ok: false, error: "There is already a supplier with that name.", status: 409 } : fail(error);
  if (!data) return { ok: false, error: "Unknown supplier.", status: 404 };
  return { ok: true, value: toSupplier(data as Record<string, unknown>) };
}

export async function setSupplierActive(service: SupabaseClient, tenantId: string, outletId: string, supplierId: string, active: boolean): Promise<Result<Supplier>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_suppliers")
    .update({ active })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", supplierId)
    .select("id, name, phone, email, notes, active")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: false, error: "Unknown supplier.", status: 404 };
  return { ok: true, value: toSupplier(data as Record<string, unknown>) };
}

// --- purchases -----------------------------------------------------------------------------------------------

const PURCHASE_COLUMNS = "id, supplier_id, reference, status, expected_date, note, total_cost, created_by_name, received_by_name, received_at, created_at";

export async function listPurchases(service: SupabaseClient, tenantId: string, outletId: string, limit = 100): Promise<Purchase[]> {
  const { data } = await service.schema("hotel").from("outlet_purchases").select(PURCHASE_COLUMNS).eq("tenant_id", tenantId).eq("outlet_id", outletId).order("created_at", { ascending: false }).limit(limit);
  const purchases = data ?? [];
  const ids = purchases.map((p) => String(p.id));
  const { data: lines } = ids.length
    ? await service.schema("hotel").from("outlet_purchase_lines").select("id, purchase_id, product_id, qty_ordered, qty_received, unit_cost").in("purchase_id", ids)
    : { data: [] as Record<string, unknown>[] };
  const byPurchase = new Map<string, PurchaseLine[]>();
  for (const l of lines ?? []) {
    const list = byPurchase.get(String(l.purchase_id)) ?? [];
    list.push({ id: String(l.id), productId: String(l.product_id), qtyOrdered: num(l.qty_ordered), qtyReceived: l.qty_received == null ? null : num(l.qty_received), unitCost: num(l.unit_cost) });
    byPurchase.set(String(l.purchase_id), list);
  }
  return purchases.map((p) => ({
    id: String(p.id),
    supplierId: (p.supplier_id as string | null) ?? null,
    reference: (p.reference as string | null) ?? null,
    status: p.status as Purchase["status"],
    expectedDate: (p.expected_date as string | null) ?? null,
    note: (p.note as string | null) ?? null,
    totalCost: num(p.total_cost),
    createdByName: (p.created_by_name as string | null) ?? null,
    receivedByName: (p.received_by_name as string | null) ?? null,
    receivedAt: (p.received_at as string | null) ?? null,
    createdAt: String(p.created_at),
    lines: byPurchase.get(String(p.id)) ?? [],
  }));
}

async function productsBelong(service: SupabaseClient, tenantId: string, outletId: string, productIds: string[]) {
  const unique = [...new Set(productIds)];
  const { data } = await service.schema("hotel").from("outlet_products").select("id").eq("tenant_id", tenantId).eq("outlet_id", outletId).in("kind", ["stock", "consumable"]).in("id", unique);
  return (data ?? []).length === unique.length;
}

/** Creates a purchase as ordered; with `receiveNow` it is received at once (a delivery that just arrived). */
export async function createPurchase(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  actor: Actor,
  input: {
    supplierId: string | null;
    reference: string | null;
    expectedDate?: string | null;
    note: string | null;
    lines: { productId: string; qty: number; unitCost: number }[];
    receiveNow: boolean;
  },
): Promise<Result<Purchase>> {
  if (!(await productsBelong(service, tenantId, outletId, input.lines.map((l) => l.productId)))) {
    return { ok: false, error: "One of those products isn't a stock item of this point of sale." };
  }
  if (input.supplierId) {
    const { data } = await service.schema("hotel").from("outlet_suppliers").select("id").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", input.supplierId).maybeSingle();
    if (!data) return { ok: false, error: "Unknown supplier." };
  }
  const { data: purchase, error } = await service
    .schema("hotel")
    .from("outlet_purchases")
    .insert({
      tenant_id: tenantId,
      outlet_id: outletId,
      supplier_id: input.supplierId,
      reference: input.reference,
      expected_date: input.expectedDate ?? null,
      note: input.note,
      status: "ordered",
      total_cost: Math.round(input.lines.reduce((s, l) => s + l.qty * l.unitCost, 0) * 100) / 100,
      created_by: actor.userId,
      created_by_name: actor.name,
    })
    .select("id")
    .single();
  if (error || !purchase) return fail(error);
  const { error: linesError } = await service
    .schema("hotel")
    .from("outlet_purchase_lines")
    .insert(input.lines.map((l) => ({ purchase_id: purchase.id, product_id: l.productId, qty_ordered: l.qty, unit_cost: l.unitCost })));
  if (linesError) {
    await service.schema("hotel").from("outlet_purchases").delete().eq("id", purchase.id);
    return fail(linesError);
  }
  if (input.receiveNow) {
    const received = await receivePurchase(service, tenantId, outletId, actor, String(purchase.id), []);
    if (!received.ok) return received;
  }
  const found = (await listPurchases(service, tenantId, outletId, 200)).find((p) => p.id === purchase.id);
  return found ? { ok: true, value: found } : { ok: false, error: "Saved, but could not be read back." };
}

/** Records what arrived (lines left out arrive as ordered) and puts it on the shelf. Only once. */
export async function receivePurchase(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  actor: Actor,
  purchaseId: string,
  lines: { lineId: string; qtyReceived: number; unitCost: number }[],
): Promise<Result<null>> {
  const { error } = await service.schema("hotel").rpc("outlet_receive_purchase", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_purchase: purchaseId,
    p_lines: lines.map((l) => ({ line_id: l.lineId, qty_received: l.qtyReceived, unit_cost: l.unitCost })),
    p_actor: actor.userId,
    p_actor_name: actor.name,
    p_business_date: await postingDate(service, tenantId),
  });
  if (error) return fail(error, /NOT_OPEN/.test(error.message) ? 409 : 400);
  await bookOutletEventsSoon(service, tenantId, outletId, actor);
  return { ok: true, value: null };
}

export async function cancelPurchase(service: SupabaseClient, tenantId: string, outletId: string, purchaseId: string): Promise<Result<null>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_purchases")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", purchaseId)
    .eq("status", "ordered")
    .select("id")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: false, error: "Only an order that hasn't arrived can be cancelled.", status: 409 };
  return { ok: true, value: null };
}

// --- counts --------------------------------------------------------------------------------------------------

const COUNT_COLUMNS = "id, status, scope, note, variance_value, created_by_name, submitted_by_name, approved_by_name, created_at, approved_at";

export async function listCounts(service: SupabaseClient, tenantId: string, outletId: string, limit = 50): Promise<StockCount[]> {
  const { data } = await service.schema("hotel").from("outlet_counts").select(COUNT_COLUMNS).eq("tenant_id", tenantId).eq("outlet_id", outletId).order("created_at", { ascending: false }).limit(limit);
  const counts = data ?? [];
  const ids = counts.map((c) => String(c.id));
  const { data: lines } = ids.length
    ? await service.schema("hotel").from("outlet_count_lines").select("id, count_id, product_id, expected, counted, unit_cost").in("count_id", ids).limit(50000)
    : { data: [] as Record<string, unknown>[] };
  const byCount = new Map<string, CountLine[]>();
  for (const l of lines ?? []) {
    const list = byCount.get(String(l.count_id)) ?? [];
    list.push({ id: String(l.id), productId: String(l.product_id), expected: num(l.expected), counted: l.counted == null ? null : num(l.counted), unitCost: num(l.unit_cost) });
    byCount.set(String(l.count_id), list);
  }
  return counts.map((c) => ({
    id: String(c.id),
    status: c.status as StockCount["status"],
    scope: (c.scope as string | null) ?? null,
    note: (c.note as string | null) ?? null,
    varianceValue: c.variance_value == null ? null : num(c.variance_value),
    createdByName: (c.created_by_name as string | null) ?? null,
    submittedByName: (c.submitted_by_name as string | null) ?? null,
    approvedByName: (c.approved_by_name as string | null) ?? null,
    createdAt: String(c.created_at),
    approvedAt: (c.approved_at as string | null) ?? null,
    lines: byCount.get(String(c.id)) ?? [],
  }));
}

/**
 * Starts a count of every active stock product (or one category's), noting what the system expects on the shelf
 * now. Only one count can be open at a time, so two people never count against different expectations.
 */
export async function startCount(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, categoryId: string | null, scopeLabel: string): Promise<Result<StockCount>> {
  const { data: open } = await service.schema("hotel").from("outlet_counts").select("id").eq("tenant_id", tenantId).eq("outlet_id", outletId).in("status", ["open", "submitted"]).limit(1);
  if ((open ?? []).length) return { ok: false, error: "A count is already under way. Finish or cancel it first.", status: 409 };
  const stock = (await loadStock(service, tenantId, outletId)).filter((s) => s.active && s.kind === "stock" && (!categoryId || s.categoryId === categoryId));
  if (!stock.length) return { ok: false, error: "There are no stock items to count." };
  const { data: count, error } = await service
    .schema("hotel")
    .from("outlet_counts")
    .insert({ tenant_id: tenantId, outlet_id: outletId, status: "open", scope: scopeLabel, created_by: actor.userId, created_by_name: actor.name })
    .select("id")
    .single();
  if (error || !count) return fail(error);
  const { error: linesError } = await service
    .schema("hotel")
    .from("outlet_count_lines")
    .insert(stock.map((s) => ({ count_id: count.id, product_id: s.productId, expected: s.onHand, unit_cost: s.avgCost })));
  if (linesError) {
    await service.schema("hotel").from("outlet_counts").delete().eq("id", count.id);
    return fail(linesError);
  }
  const found = (await listCounts(service, tenantId, outletId, 5)).find((c) => c.id === count.id);
  return found ? { ok: true, value: found } : { ok: false, error: "Started, but could not be read back." };
}

async function countStatus(service: SupabaseClient, tenantId: string, outletId: string, countId: string) {
  const { data } = await service.schema("hotel").from("outlet_counts").select("status").eq("tenant_id", tenantId).eq("outlet_id", outletId).eq("id", countId).maybeSingle();
  return (data?.status as StockCount["status"] | undefined) ?? null;
}

/** Saves counted quantities while the count is open (empty = not counted yet). */
export async function saveCountLines(service: SupabaseClient, tenantId: string, outletId: string, countId: string, lines: { lineId: string; counted: number | null }[]): Promise<Result<null>> {
  const status = await countStatus(service, tenantId, outletId, countId);
  if (!status) return { ok: false, error: "Unknown stock count.", status: 404 };
  if (status !== "open") return { ok: false, error: "This count is no longer open for changes.", status: 409 };
  for (const l of lines) {
    const { error } = await service.schema("hotel").from("outlet_count_lines").update({ counted: l.counted }).eq("count_id", countId).eq("id", l.lineId);
    if (error) return fail(error);
  }
  return { ok: true, value: null };
}

export async function submitCount(service: SupabaseClient, tenantId: string, outletId: string, countId: string, actor: Actor): Promise<Result<null>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_counts")
    .update({ status: "submitted", submitted_by: actor.userId, submitted_by_name: actor.name, submitted_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", countId)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: false, error: "Only an open count can be submitted.", status: 409 };
  return { ok: true, value: null };
}

/** Sends a submitted count back for recounting. */
export async function reopenCount(service: SupabaseClient, tenantId: string, outletId: string, countId: string): Promise<Result<null>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_counts")
    .update({ status: "open", submitted_by: null, submitted_by_name: null, submitted_at: null })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", countId)
    .eq("status", "submitted")
    .select("id")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: false, error: "Only a submitted count can be sent back.", status: 409 };
  return { ok: true, value: null };
}

export async function approveCount(service: SupabaseClient, tenantId: string, outletId: string, countId: string, actor: Actor): Promise<Result<{ varianceValue: number }>> {
  const { data, error } = await service.schema("hotel").rpc("outlet_approve_count", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_count: countId,
    p_actor: actor.userId,
    p_actor_name: actor.name,
    p_business_date: await postingDate(service, tenantId),
  });
  if (error) return fail(error, /NOT_SUBMITTED/.test(error.message) ? 409 : 400);
  await bookOutletEventsSoon(service, tenantId, outletId, actor);
  checkOutletLowStockSoon(service, tenantId, outletId);
  return { ok: true, value: { varianceValue: num((data as { variance_value?: unknown } | null)?.variance_value) } };
}

export async function cancelCount(service: SupabaseClient, tenantId: string, outletId: string, countId: string): Promise<Result<null>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_counts")
    .update({ status: "cancelled" })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", countId)
    .in("status", ["open", "submitted"])
    .select("id")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: false, error: "That count is already finished.", status: 409 };
  return { ok: true, value: null };
}
