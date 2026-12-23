import type { SupabaseClient } from "@supabase/supabase-js";
import { postingDate } from "@/lib/hms/business-date";
import { bookOutletEventsSoon } from "@/lib/hms/outlet-accounting";
import { checkOutletLowStockSoon } from "@/lib/hms/outlet-cover";
import { loadTimeMinutes } from "@/lib/hms/outlet-services";
import { tillErrorMessage, type GuestHit, type PaymentMethod, type Sale, type SaleInput, type Shift, type ShiftSummary, type TillProduct } from "@/lib/hms/outlet-till-rules";
import type { Actor } from "@/lib/hms/outlet-stock";

/*
 * The till of a point of sale (migration 20270101100000). Sales, voids and shift close go through the database
 * functions outlet_record_sale / outlet_void_sale / outlet_close_shift so totals, stock and room charges are written
 * together. Callers have already checked the person holds the outlet.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
const num = (v: unknown) => (v == null ? 0 : Number(v));
const fail = (error: { message?: string } | null, status = 400) => ({ ok: false as const, error: tillErrorMessage(error?.message), status });

export async function tillAvailable(service: SupabaseClient): Promise<boolean> {
  const { error } = await service.schema("hotel").from("outlet_shifts").select("id", { head: true, count: "exact" }).limit(1);
  return !error || !/does not exist|could not find|PGRST205|42P01/i.test(`${error.code} ${error.message}`);
}

const toShift = (r: Record<string, unknown>): Shift => ({
  id: String(r.id),
  status: r.status as Shift["status"],
  openingFloat: num(r.opening_float),
  openedByName: (r.opened_by_name as string | null) ?? null,
  openedAt: String(r.opened_at),
  businessDate: String(r.business_date),
  expectedCash: r.expected_cash == null ? null : num(r.expected_cash),
  countedCash: r.counted_cash == null ? null : num(r.counted_cash),
  overShort: r.over_short == null ? null : num(r.over_short),
  closeNote: (r.close_note as string | null) ?? null,
  closedByName: (r.closed_by_name as string | null) ?? null,
  closedAt: (r.closed_at as string | null) ?? null,
});

// --- products for the till -----------------------------------------------------------------------------------

/** What can be sold: active stock items and services, with what is on the shelf for stock items. */
export async function loadTillProducts(service: SupabaseClient, tenantId: string, outletId: string): Promise<TillProduct[]> {
  const [products, stock, minutes] = await Promise.all([
    service
      .schema("hotel")
      .from("outlet_products")
      .select("id, name, barcode, sku, kind, category_id, sell_price")
      .eq("tenant_id", tenantId)
      .eq("outlet_id", outletId)
      .eq("active", true)
      .in("kind", ["stock", "service"])
      .order("name")
      .limit(5000),
    service.schema("hotel").from("outlet_stock").select("product_id, on_hand").eq("tenant_id", tenantId).eq("outlet_id", outletId).limit(5000),
    loadTimeMinutes(service, tenantId, outletId),
  ]);
  const onHand = new Map((stock.data ?? []).map((r) => [String(r.product_id), num(r.on_hand)]));
  return (products.data ?? []).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    barcode: (p.barcode as string | null) ?? null,
    sku: (p.sku as string | null) ?? null,
    kind: p.kind as TillProduct["kind"],
    categoryId: (p.category_id as string | null) ?? null,
    price: num(p.sell_price),
    onHand: p.kind === "stock" ? (onHand.get(String(p.id)) ?? 0) : null,
    minutes: p.kind === "service" ? (minutes.get(String(p.id)) ?? null) : null,
  }));
}

// --- shifts --------------------------------------------------------------------------------------------------

export async function loadOpenShift(service: SupabaseClient, tenantId: string, outletId: string): Promise<Shift | null> {
  const { data } = await service
    .schema("hotel")
    .from("outlet_shifts")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("status", "open")
    .maybeSingle();
  return data ? toShift(data) : null;
}

/** The last count at this outlet within 12 hours, while no till is open: the next person's float (count-and-handover). */
export async function loadLastCount(service: SupabaseClient, tenantId: string, outletId: string): Promise<{ amount: number; byName: string | null; closedAt: string } | null> {
  const { data } = await service
    .schema("hotel")
    .from("outlet_shifts")
    .select("counted_cash, closed_by_name, closed_at")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("status", "closed")
    .gte("closed_at", new Date(Date.now() - 12 * 3_600_000).toISOString())
    .order("closed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data || data.counted_cash == null) return null;
  return { amount: num(data.counted_cash), byName: (data.closed_by_name as string | null) ?? null, closedAt: String(data.closed_at) };
}

export async function openShift(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, openingFloat: number): Promise<Result<Shift>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_shifts")
    .insert({
      tenant_id: tenantId,
      outlet_id: outletId,
      opening_float: openingFloat,
      opened_by: actor.userId,
      opened_by_name: actor.name,
      business_date: await postingDate(service, tenantId),
    })
    .select("*")
    .single();
  if (error || !data) return fail(error, error?.code === "23505" ? 409 : 400);
  return { ok: true, value: toShift(data) };
}

export async function closeShift(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  actor: Actor,
  input: { shiftId: string; countedCash: number; note?: string | null },
): Promise<Result<Shift>> {
  const { data, error } = await service.schema("hotel").rpc("outlet_close_shift", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_shift: input.shiftId,
    p_counted: input.countedCash,
    p_note: input.note ?? null,
    p_actor: actor.userId,
    p_actor_name: actor.name,
  });
  if (error || !data) return fail(error, 409);
  await bookOutletEventsSoon(service, tenantId, outletId, actor);
  return { ok: true, value: toShift(data as Record<string, unknown>) };
}

/** Shifts newest first with their takings (sales, voids, money by method, cash that should be in the drawer). */
export async function loadShiftSummaries(service: SupabaseClient, tenantId: string, outletId: string, limit = 30): Promise<ShiftSummary[]> {
  const { data: shifts } = await service
    .schema("hotel")
    .from("outlet_shifts")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .order("opened_at", { ascending: false })
    .limit(limit);
  const rows = (shifts ?? []).map(toShift);
  if (!rows.length) return [];
  const { data: sales } = await service
    .schema("hotel")
    .from("outlet_sales")
    .select("shift_id, status, total, outlet_sale_payments(method, amount)")
    .eq("tenant_id", tenantId)
    .in(
      "shift_id",
      rows.map((r) => r.id),
    )
    .limit(20000);
  return rows.map((s) => {
    const mine = (sales ?? []).filter((x) => x.shift_id === s.id);
    const done = mine.filter((x) => x.status === "completed");
    const byMethod: Record<PaymentMethod, number> = { cash: 0, pos: 0, transfer: 0, room: 0 };
    for (const sale of done) {
      for (const p of (sale.outlet_sale_payments ?? []) as { method: PaymentMethod; amount: number }[]) byMethod[p.method] += num(p.amount);
    }
    return {
      ...s,
      sales: done.length,
      voided: mine.length - done.length,
      total: done.reduce((t, x) => t + num(x.total), 0),
      byMethod,
      cashInDrawer: s.openingFloat + byMethod.cash,
    };
  });
}

// --- sales ---------------------------------------------------------------------------------------------------

export async function recordSale(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, input: SaleInput): Promise<Result<string>> {
  const { data, error } = await service.schema("hotel").rpc("outlet_record_sale", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_shift: input.shiftId,
    p_lines: input.lines.map((l) => ({ product_id: l.productId, qty: l.qty })),
    p_discount: input.discount ?? 0,
    p_payments: input.payments.map((p) => ({
      method: p.method,
      amount: p.amount,
      tendered: p.method === "cash" ? (p.tendered ?? p.amount) : null,
      reservation_id: p.method === "room" ? p.reservationId : null,
    })),
    p_note: input.note ?? null,
    p_actor: actor.userId,
    p_actor_name: actor.name,
    p_business_date: await postingDate(service, tenantId),
  });
  if (error || !data) return fail(error, /SHORT|SHIFT/.test(error?.message ?? "") ? 409 : 400);
  await bookOutletEventsSoon(service, tenantId, outletId, actor);
  checkOutletLowStockSoon(service, tenantId, outletId);
  return { ok: true, value: String(data) };
}

export async function voidSale(service: SupabaseClient, tenantId: string, outletId: string, actor: Actor, saleId: string, reason: string): Promise<Result<string>> {
  const { data, error } = await service.schema("hotel").rpc("outlet_void_sale", {
    p_tenant: tenantId,
    p_outlet: outletId,
    p_sale: saleId,
    p_reason: reason,
    p_actor: actor.userId,
    p_actor_name: actor.name,
    p_business_date: await postingDate(service, tenantId),
  });
  if (error || !data) return fail(error, 409);
  await bookOutletEventsSoon(service, tenantId, outletId, actor);
  return { ok: true, value: String(data) };
}

/** Sales with their lines and payments: one sale (`saleId`), a shift's, or the latest. */
export async function loadSales(
  service: SupabaseClient,
  tenantId: string,
  outletId: string,
  filter: { saleId?: string; shiftId?: string; limit?: number } = {},
): Promise<Sale[]> {
  let q = service
    .schema("hotel")
    .from("outlet_sales")
    .select(
      "id, number, status, subtotal, discount, total, note, sold_by_name, created_at, business_date, voided_by_name, void_reason, outlet_sale_lines(product_id, name, kind, qty, unit_price, line_total), outlet_sale_payments(method, amount, tendered, change_given, reservation_id)",
    )
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .order("created_at", { ascending: false })
    .limit(filter.limit ?? 50);
  if (filter.saleId) q = q.eq("id", filter.saleId);
  if (filter.shiftId) q = q.eq("shift_id", filter.shiftId);
  const { data } = await q;
  const reservationIds = [
    ...new Set(
      (data ?? []).flatMap((s) => ((s.outlet_sale_payments ?? []) as { reservation_id: string | null }[]).map((p) => p.reservation_id).filter(Boolean) as string[]),
    ),
  ];
  const guests = reservationIds.length ? await guestLabels(service, tenantId, reservationIds) : new Map<string, string>();
  return (data ?? []).map((s) => ({
    id: String(s.id),
    number: num(s.number),
    status: s.status as Sale["status"],
    subtotal: num(s.subtotal),
    discount: num(s.discount),
    total: num(s.total),
    note: (s.note as string | null) ?? null,
    soldByName: (s.sold_by_name as string | null) ?? null,
    createdAt: String(s.created_at),
    businessDate: String(s.business_date),
    voidedByName: (s.voided_by_name as string | null) ?? null,
    voidReason: (s.void_reason as string | null) ?? null,
    lines: ((s.outlet_sale_lines ?? []) as Record<string, unknown>[]).map((l) => ({
      productId: String(l.product_id),
      name: String(l.name),
      kind: String(l.kind),
      qty: num(l.qty),
      unitPrice: num(l.unit_price),
      lineTotal: num(l.line_total),
    })),
    payments: ((s.outlet_sale_payments ?? []) as Record<string, unknown>[]).map((p) => ({
      method: p.method as PaymentMethod,
      amount: num(p.amount),
      tendered: p.tendered == null ? null : num(p.tendered),
      changeGiven: num(p.change_given),
      guest: p.reservation_id ? (guests.get(String(p.reservation_id)) ?? "Guest") : null,
    })),
  }));
}

// --- in-house guests (charge to room) ------------------------------------------------------------------------

type ResRow = {
  id: string;
  room_unit_id: string | null;
  reservation_guests: { is_primary: boolean; guests: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null }[] | null;
};

const guestName = (r: ResRow) => {
  const primary = r.reservation_guests?.find((e) => e.is_primary) ?? r.reservation_guests?.[0];
  const g = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
  return g ? `${g.first_name ?? ""} ${g.last_name ?? ""}`.trim() || "Guest" : "Guest";
};

async function roomCodes(service: SupabaseClient, tenantId: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { data } = await service.schema("hotel").from("room_units").select("id, room_code").eq("tenant_id", tenantId).in("id", ids);
  return new Map((data ?? []).map((u) => [String(u.id), String(u.room_code)]));
}

async function guestLabels(service: SupabaseClient, tenantId: string, reservationIds: string[]) {
  const { data } = await service
    .schema("hotel")
    .from("reservations")
    .select("id, room_unit_id, reservation_guests(is_primary, guests(first_name, last_name))")
    .eq("tenant_id", tenantId)
    .in("id", reservationIds);
  const rows = (data ?? []) as unknown as ResRow[];
  const rooms = await roomCodes(service, tenantId, rows.map((r) => r.room_unit_id).filter(Boolean) as string[]);
  return new Map(rows.map((r) => [r.id, `${guestName(r)}${r.room_unit_id && rooms.get(r.room_unit_id) ? `, room ${rooms.get(r.room_unit_id)}` : ""}`]));
}

/** Checked-in guests with a room whose name or room number matches, for charge to room. */
export async function searchInHouseGuests(service: SupabaseClient, tenantId: string, query: string): Promise<GuestHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const { data } = await service
    .schema("hotel")
    .from("reservations")
    .select("id, room_unit_id, reservation_guests(is_primary, guests(first_name, last_name))")
    .eq("tenant_id", tenantId)
    .eq("status", "checked_in")
    .not("room_unit_id", "is", null)
    .limit(1000);
  const rows = (data ?? []) as unknown as ResRow[];
  const rooms = await roomCodes(service, tenantId, rows.map((r) => r.room_unit_id).filter(Boolean) as string[]);
  return rows
    .map((r) => ({ reservationId: r.id, guestName: guestName(r), roomCode: r.room_unit_id ? (rooms.get(r.room_unit_id) ?? null) : null }))
    .filter((h) => h.guestName.toLowerCase().includes(q) || (h.roomCode ?? "").toLowerCase() === q || (h.roomCode ?? "").toLowerCase().startsWith(q))
    .sort((a, b) => (a.roomCode ?? "").localeCompare(b.roomCode ?? "", undefined, { numeric: true }))
    .slice(0, 12);
}
