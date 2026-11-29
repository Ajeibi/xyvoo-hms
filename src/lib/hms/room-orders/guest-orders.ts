import type { SupabaseClient } from "@supabase/supabase-js";
import { computeBillTotals } from "@/lib/hms/fb-bill-rules";
import { loadPublicMenu } from "@/lib/hms/fb-menu";
import { groupsForMenuItem } from "@/lib/hms/fb-modifier-rules";
import { loadModifierSetup, loadOrderItemModifiers } from "@/lib/hms/fb-modifiers";
import {
  createFbOrder,
  findOrderByClientRef,
  insertResolvedOrderLine,
  recalcOrderSubtotal,
  type ResolvedOrderLine,
  resolveOrderLine,
  sendOrderToKitchen,
} from "@/lib/hms/fb-orders";
import { roundMoney } from "@/lib/hms/fb-payment-rules";
import { type FbPricingNow, loadPricingNow } from "@/lib/hms/fb-pricing";
import { priceWithRules } from "@/lib/hms/fb-price-rules";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { fetchFolioLines, getTenantFolioSettings } from "@/lib/hms/folio";
import { creditLimitState } from "@/lib/hms/folio-credit-limits-shared";
import { emitNotification, writeAuditLog } from "@/lib/hms/front-desk-ops";
import type { RoomSession } from "@/lib/hms/room-orders/access";
import {
  DELIVERY_FEE_LINE_NAME,
  GUEST_CLIENT_REF_PREFIX,
  type GuestMenuCategory,
  type GuestOrderLine,
  type GuestOrderView,
  type GuestPayment,
  guestOrderStage,
  hoursText,
  ROOM_CHARGE_REASONS,
  type RoomChargeOption,
  roomChargeFor,
} from "@/lib/hms/room-orders/guest-shared";
import { type RoomOrderSettings, roomOrderingOpenAt } from "@/lib/hms/room-orders/settings";

/**
 * In-room ordering for the guest (docs/HMS_ROOM_SERVICE_PLAN.md, RS-3 to RS-5). Server only.
 * Always called with a room session that readRoomSession has checked; the stay and room come
 * from that session, never from the browser. Every order is priced here from the menu.
 */

const OPEN_STATUSES = ["open", "sent_to_kitchen", "ready"];

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}

function hhmmFromMinute(minute: number): string {
  const h = Math.floor(minute / 60) % 24;
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Can a guest order right now? Switched on, an outlet chosen, and within the opening hours. */
export function orderingOpenState(settings: RoomOrderSettings, pricing: FbPricingNow): { open: boolean; reason: string | null } {
  if (!settings.enabled || !settings.outletId) return { open: false, reason: "Ordering from your room isn't available right now. Please call the front desk." };
  if (!roomOrderingOpenAt(settings, hhmmFromMinute(pricing.clock.minute))) {
    const hours = hoursText(settings.hoursOpen, settings.hoursClose);
    return { open: false, reason: hours ? `Room service takes orders from ${hours}.` : "Room service is closed right now." };
  }
  return { open: true, reason: null };
}

/** The outlet's menu as the guest sees it: available items only, priced now, with their choices. */
export async function loadGuestMenu(
  db: SupabaseClient,
  tenantId: string,
  outletId: string,
  pricing: FbPricingNow,
): Promise<{ outletName: string | null; categories: GuestMenuCategory[] }> {
  const [outlets, setup] = await Promise.all([loadPublicMenu(db, tenantId), loadModifierSetup(db, tenantId)]);
  const outlet = outlets.find((o) => o.id === outletId);
  if (!outlet) return { outletName: null, categories: [] };
  const categories = outlet.categories.map((cat) => ({
    id: cat.id,
    name: cat.name,
    items: cat.items.map((item) => {
      const ruled = priceWithRules(item.price, { outlet_id: outlet.id, category_id: cat.id }, pricing.rules, pricing.clock);
      const choices = groupsForMenuItem(item.id, setup)
        .filter((g) => g.is_active)
        .map((g) => ({
          id: g.id,
          name: g.name,
          min: g.min_select,
          max: g.max_select,
          options: g.options.filter((o) => o.is_active).map((o) => ({ id: o.id, name: o.name, priceDelta: roundMoney(o.price_delta) })),
        }))
        .filter((g) => g.options.length > 0);
      return {
        id: item.id,
        name: item.name,
        description: item.description,
        price: ruled.price,
        listPrice: ruled.rule ? ruled.listPrice : null,
        choices,
      };
    }),
  }));
  return { outletName: outlet.name, categories };
}

type StayRow = {
  id: string;
  credit_limit: number | string | null;
  no_room_charges: boolean | null;
  reservation_guests: { is_primary: boolean; guests: { first_name: string | null } | { first_name: string | null }[] | null }[] | null;
};

export async function loadGuestStay(db: SupabaseClient, tenantId: string, reservationId: string) {
  const { data, error } = await db
    .schema("hotel")
    .from("reservations")
    .select("id,credit_limit,no_room_charges,reservation_guests(is_primary,guests(first_name))")
    .eq("tenant_id", tenantId)
    .eq("id", reservationId)
    .maybeSingle();
  if (error) console.warn("[room orders] stay not read", error.message);
  const stay = (data as StayRow | null) ?? null;
  const primary = stay?.reservation_guests?.find((g) => g.is_primary) ?? stay?.reservation_guests?.[0];
  const guest = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
  return {
    found: Boolean(stay),
    creditLimit: stay?.credit_limit != null ? num(stay.credit_limit) : null,
    // Unreadable reads as "cash only": never offer a room charge we can't check.
    noRoomCharges: stay ? stay.no_room_charges === true : true,
    firstName: guest?.first_name?.trim() || null,
  };
}

/**
 * May this stay charge to the room, and how much room is left under its credit limit? Room orders
 * not yet posted to the folio (they post at delivery) count against the limit already.
 */
export async function roomChargeOption(
  db: SupabaseClient,
  tenantId: string,
  reservationId: string,
  settings: RoomOrderSettings,
  stay: { creditLimit: number | null; noRoomCharges: boolean },
): Promise<RoomChargeOption> {
  if (!settings.allowRoomCharge) return { allowed: false, reason: ROOM_CHARGE_REASONS.hotelOff, headroom: null };
  if (stay.noRoomCharges) return { allowed: false, reason: ROOM_CHARGE_REASONS.cashOnly, headroom: null };

  const [lines, folioSettings, pendingRes] = await Promise.all([
    fetchFolioLines(db, tenantId, reservationId),
    getTenantFolioSettings(db, tenantId),
    db
      .schema("hotel")
      .from("fb_orders")
      .select("subtotal")
      .eq("tenant_id", tenantId)
      .eq("reservation_id", reservationId)
      .eq("source", "guest_room")
      .eq("guest_payment", "room")
      .in("status", OPEN_STATUSES)
      .is("settled_at", null),
  ]);
  const credit = creditLimitState(lines, stay.creditLimit, folioSettings.defaultCreditLimit);
  if (credit.limit == null) return { allowed: true, reason: null, headroom: null };
  const pending = (pendingRes.data ?? []).reduce((sum, r) => sum + num(r.subtotal), 0);
  const headroom = roundMoney(credit.limit - credit.balance - pending);
  if (headroom <= 0) return { allowed: false, reason: ROOM_CHARGE_REASONS.overLimit, headroom: 0 };
  return { allowed: true, reason: null, headroom };
}

// ---------------------------------------------------------------------------------------------
// "My orders"

type OrderRow = {
  id: string;
  order_number: string;
  status: string;
  created_at: string;
  sent_to_kitchen_at: string | null;
  kitchen_ready_at: string | null;
  served_at: string | null;
  guest_accepted_at: string | null;
  guest_rejected_reason: string | null;
  guest_payment: GuestPayment | null;
  subtotal: number | string;
  notes: string | null;
};

const ORDER_COLUMNS =
  "id,order_number,status,created_at,sent_to_kitchen_at,kitchen_ready_at,served_at,guest_accepted_at,guest_rejected_reason,guest_payment,subtotal,notes";

/** The stay's own room orders, newest first, in the guest's words. */
export async function listGuestOrders(db: SupabaseClient, tenantId: string, reservationId: string, limit = 20): Promise<GuestOrderView[]> {
  const { data, error } = await db
    .schema("hotel")
    .from("fb_orders")
    .select(ORDER_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .eq("source", "guest_room")
    .neq("status", "merged")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.warn("[room orders] orders not read", error.message);
    return [];
  }
  const orders = (data ?? []) as OrderRow[];
  if (!orders.length) return [];

  const { data: itemRows } = await db
    .schema("hotel")
    .from("fb_order_items")
    .select("id,order_id,menu_item_id,name_snapshot,price_snapshot,quantity,kitchen_status,notes,created_at")
    .in(
      "order_id",
      orders.map((o) => o.id),
    )
    .order("created_at", { ascending: true });
  const items = (itemRows ?? []) as {
    id: string;
    order_id: string;
    menu_item_id: string | null;
    name_snapshot: string;
    price_snapshot: number | string;
    quantity: number;
    kitchen_status: string;
    notes: string | null;
  }[];
  const modifiers = await loadOrderItemModifiers(
    db,
    items.map((i) => i.id),
  );

  return orders.map((o) => {
    const mine = items.filter((i) => i.order_id === o.id);
    const isFee = (i: (typeof mine)[number]) => !i.menu_item_id && i.name_snapshot === DELIVERY_FEE_LINE_NAME;
    const food = mine.filter((i) => !isFee(i));
    // Each portion is its own line on the ticket; the guest sees "2 × Club sandwich".
    const grouped = new Map<string, GuestOrderLine>();
    for (const i of food) {
      if (i.kitchen_status === "voided") continue;
      const choices = (modifiers.get(i.id) ?? []).map((m) => m.option_name);
      const key = [i.name_snapshot, choices.join(","), i.notes ?? ""].join("|");
      const line = grouped.get(key);
      if (line) line.quantity += Number(i.quantity) || 1;
      else grouped.set(key, { name: i.name_snapshot, quantity: Number(i.quantity) || 1, choices, notes: i.notes });
    }
    const stage = guestOrderStage({
      status: o.status,
      sent_to_kitchen_at: o.sent_to_kitchen_at,
      kitchen_ready_at: o.kitchen_ready_at,
      served_at: o.served_at,
      guest_accepted_at: o.guest_accepted_at,
      guest_rejected_reason: o.guest_rejected_reason,
      itemStatuses: food.map((i) => i.kitchen_status),
    });
    return {
      id: o.id,
      number: o.order_number,
      placedAt: o.created_at,
      stage,
      declinedReason: stage === "declined" ? o.guest_rejected_reason : null,
      lines: [...grouped.values()],
      deliveryFee: roundMoney(mine.filter((i) => isFee(i) && i.kitchen_status !== "voided").reduce((s, i) => s + num(i.price_snapshot) * (Number(i.quantity) || 1), 0)),
      total: num(o.subtotal),
      payment: o.guest_payment,
      notes: o.notes,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Placing an order

export type GuestOrderInput = {
  clientRef: string;
  payment: GuestPayment;
  notes: string | null;
  lines: { menuItemId: string; quantity: number; optionIds: string[]; notes: string | null }[];
};

export type PlaceGuestOrderResult =
  | { ok: true; orderId: string; duplicate: boolean }
  | { ok: false; status: number; error: string };

const refuse = (status: number, error: string): PlaceGuestOrderResult => ({ ok: false, status, error });

export async function placeGuestOrder(
  db: SupabaseClient,
  input: { tenantId: string; session: RoomSession; settings: RoomOrderSettings; order: GuestOrderInput },
): Promise<PlaceGuestOrderResult> {
  const { tenantId, session, settings, order } = input;
  const clientRef = `${GUEST_CLIENT_REF_PREFIX}${order.clientRef}`;

  // A second tap (or a retry after a lost answer) returns the first order, never a copy.
  const already = await findGuestOrderByRef(db, tenantId, clientRef, session.reservationId);
  if (already === "other") return refuse(409, "Something went wrong with this order. Please refresh the page and try again.");
  if (already) return { ok: true, orderId: already, duplicate: true };

  const pricing = await loadPricingNow(db, tenantId);
  const openState = orderingOpenState(settings, pricing);
  if (!openState.open || !settings.outletId) return refuse(409, openState.reason ?? "Ordering is closed right now.");
  if (!order.lines.length) return refuse(422, "Add something to your order first.");

  // Only what the guest can see on the room-service menu right now (available, not 86'd).
  const menu = await loadGuestMenu(db, tenantId, settings.outletId, pricing);
  const onMenu = new Set(menu.categories.flatMap((c) => c.items.map((i) => i.id)));

  const resolved: { line: ResolvedOrderLine; quantity: number }[] = [];
  for (const line of order.lines) {
    if (!onMenu.has(line.menuItemId)) return refuse(409, "Something in your basket is no longer available. Please check your basket.");
    const result = await resolveOrderLine(db, tenantId, { menuItemId: line.menuItemId, modifierOptionIds: line.optionIds, notes: line.notes }, pricing);
    if (!result.line) return refuse(409, result.error ?? "Something in your basket is no longer available.");
    resolved.push({ line: result.line, quantity: line.quantity });
  }

  const fee = settings.deliveryFee ?? 0;
  const itemsTotal = roundMoney(resolved.reduce((sum, r) => sum + r.line.unitPrice * r.quantity, 0) + fee);
  const fbSettings = await getTenantFbSettings(db, tenantId);
  const expectedTotal = computeBillTotals(itemsTotal, fbSettings.billRates).total;
  if (settings.maxOrderAmount != null && expectedTotal > settings.maxOrderAmount) {
    return refuse(422, "This order is more than the hotel takes from a room in one go. Please make it smaller or call the front desk.");
  }

  if (order.payment === "room") {
    const stay = await loadGuestStay(db, tenantId, session.reservationId);
    const option = await roomChargeOption(db, tenantId, session.reservationId, settings, stay);
    const offer = roomChargeFor(option, expectedTotal);
    if (!offer.offered) return refuse(422, offer.reason ?? ROOM_CHARGE_REASONS.overLimit);
  }

  const created = await createFbOrder(db, {
    tenantId,
    outletId: settings.outletId,
    tabLabel: `Room ${session.roomCode}`,
    reservationId: session.reservationId,
    placedBy: null,
    notes: order.notes ?? undefined,
    clientRef,
    guestRoom: { roomUnitId: session.roomUnitId, payment: order.payment },
  });
  if (created.duplicateOf) {
    const again = await findGuestOrderByRef(db, tenantId, clientRef, session.reservationId);
    if (again && again !== "other") return { ok: true, orderId: again, duplicate: true };
    return refuse(409, "Something went wrong with this order. Please refresh the page and try again.");
  }
  if (created.error || !created.order) {
    console.error("[room orders] order not created", created.error);
    return refuse(500, "Your order didn't go through. Please try again or call the front desk.");
  }
  const orderId = created.order.id;

  for (const { line, quantity } of resolved) {
    for (let i = 0; i < quantity; i += 1) {
      const added = await insertResolvedOrderLine(db, tenantId, orderId, line);
      if (added.error) {
        await abandonOrder(db, tenantId, orderId);
        console.error("[room orders] line not added", added.error);
        return refuse(500, "Your order didn't go through. Please try again or call the front desk.");
      }
    }
  }

  if (fee > 0) {
    // Not a dish: it never goes to the kitchen, so it is written as already served.
    const { error } = await db.schema("hotel").from("fb_order_items").insert({
      tenant_id: tenantId,
      order_id: orderId,
      menu_item_id: null,
      name_snapshot: DELIVERY_FEE_LINE_NAME,
      price_snapshot: fee,
      quantity: 1,
      kitchen_status: "served",
      course: 0,
    });
    if (error) {
      await abandonOrder(db, tenantId, orderId);
      console.error("[room orders] delivery fee not added", error.message);
      return refuse(500, "Your order didn't go through. Please try again or call the front desk.");
    }
    await recalcOrderSubtotal(db, orderId, tenantId);
  }

  // With "staff must accept" on, the order waits in the outlet's queue (RS-6). Otherwise it goes
  // straight to the kitchen and counts as accepted.
  if (!settings.needsStaffAccept) {
    const sent = await sendOrderToKitchen(db, tenantId, orderId, "all");
    if (sent.error) console.warn("[room orders] not sent to kitchen", sent.error);
    else await db.schema("hotel").from("fb_orders").update({ guest_accepted_at: new Date().toISOString() }).eq("id", orderId).eq("tenant_id", tenantId);
  }

  const portions = resolved.reduce((n, r) => n + r.quantity, 0);
  await writeAuditLog({
    tenantId,
    actorUserId: null,
    action: "room_order_placed",
    entityType: "fb_order",
    entityId: orderId,
    after: {
      order_number: created.order.order_number,
      room_code: session.roomCode,
      reservation_id: session.reservationId,
      way_in: session.wayIn,
      payment: order.payment,
      items: portions,
      total: expectedTotal,
      waits_for_staff: settings.needsStaffAccept,
    },
  }).catch((e) => console.warn("[room orders] audit not written", e));

  await emitNotification({
    tenantId,
    type: "room_order_placed",
    title: `Room ${session.roomCode} ordered`,
    body: `${portions} item${portions === 1 ? "" : "s"}, ${order.payment === "room" ? "charge to room" : "pay on delivery"}.${settings.needsStaffAccept ? " Waiting for you to accept." : ""}`,
    severity: "info",
    entityType: "fb_order",
    entityId: orderId,
  }).catch((e) => console.warn("[room orders] staff not told", e));

  return { ok: true, orderId, duplicate: false };
}

/** The order made with this reference: its id, "other" when it belongs to another stay, or null. */
async function findGuestOrderByRef(db: SupabaseClient, tenantId: string, clientRef: string, reservationId: string): Promise<string | "other" | null> {
  const id = await findOrderByClientRef(db, tenantId, clientRef);
  if (!id) return null;
  const { data } = await db.schema("hotel").from("fb_orders").select("reservation_id").eq("id", id).eq("tenant_id", tenantId).maybeSingle();
  return data?.reservation_id === reservationId ? id : "other";
}

/** A half-made order never reaches the queue: it is voided at once. */
async function abandonOrder(db: SupabaseClient, tenantId: string, orderId: string) {
  await db
    .schema("hotel")
    .from("fb_orders")
    .update({ status: "voided", voided_at: new Date().toISOString(), guest_rejected_reason: "It didn't go through. Please order again." })
    .eq("id", orderId)
    .eq("tenant_id", tenantId);
}
