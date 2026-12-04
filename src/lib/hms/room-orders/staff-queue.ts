import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chargeFbOrderToRoom,
  loadOrderById,
  loadOrders,
  markFbOrderServed,
  sendOrderToKitchen,
  settleFbOrderAtOutlet,
  voidFbOrder,
} from "@/lib/hms/fb-orders";
import { roundMoney } from "@/lib/hms/fb-payment-rules";
import type { FbOrderWithItems } from "@/lib/hms/fb-types";
import { cancelNeeds } from "@/lib/hms/fb-void-rules";
import { fetchFolioLines, getTenantFolioSettings, verifyManagerPin } from "@/lib/hms/folio";
import { creditLimitState } from "@/lib/hms/folio-credit-limits-shared";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import {
  ROOM_ORDER_WAIT_ALERT_MINUTES,
  type RoomOrderCard,
  roomOrderStaffStage,
  type WaitingRoomOrder,
} from "@/lib/hms/room-orders/staff-shared";

/**
 * In-room ordering at the outlet (docs/HMS_ROOM_SERVICE_PLAN.md, RS-6 and RS-7). Server only.
 * Guest orders wait in the "From rooms" queue until staff accept (to the kitchen) or decline
 * (the guest sees why). At delivery the bill is settled the way the guest chose: a room charge
 * posts to the folio only then, so a declined or voided order never touches the bill.
 */

const OPEN_STATUSES = ["open", "sent_to_kitchen", "ready"] as const;

type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}

/** The dishes the guest ordered: the delivery fee line has no menu item and never goes to the kitchen. */
const dishes = (order: FbOrderWithItems) => order.items.filter((i) => i.menu_item_id !== null && i.kitchen_status !== "voided");

type GuestEmbed = { is_primary: boolean; guests: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null };
type StayRow = {
  id: string;
  status: string;
  credit_limit: number | string | null;
  no_room_charges: boolean | null;
  reservation_guests: GuestEmbed[] | null;
};

function guestName(stay: StayRow | undefined): string {
  const list = stay?.reservation_guests ?? [];
  const primary = list.find((g) => g.is_primary) ?? list[0];
  const g = Array.isArray(primary?.guests) ? primary?.guests[0] : primary?.guests;
  return [g?.first_name, g?.last_name].filter(Boolean).join(" ").trim() || "Guest";
}

/** Room codes and phone extensions; works before the extension column exists. */
async function loadRooms(db: SupabaseClient, tenantId: string, ids: string[]) {
  const map = new Map<string, { code: string; extension: string | null }>();
  if (!ids.length) return map;
  let rows: { id: string; room_code: string; phone_extension?: string | null }[] = [];
  const withExt = await db.schema("hotel").from("room_units").select("id,room_code,phone_extension").eq("tenant_id", tenantId).in("id", ids);
  if (withExt.error) {
    const plain = await db.schema("hotel").from("room_units").select("id,room_code").eq("tenant_id", tenantId).in("id", ids);
    rows = (plain.data ?? []) as typeof rows;
  } else {
    rows = (withExt.data ?? []) as typeof rows;
  }
  for (const r of rows) map.set(r.id, { code: r.room_code, extension: r.phone_extension?.trim() || null });
  return map;
}

/** Every guest room order still open at the hotel, with what the outlet needs to act on it. */
export async function loadRoomOrderQueue(db: SupabaseClient, tenantId: string): Promise<RoomOrderCard[]> {
  const { data: idRows, error } = await db
    .schema("hotel")
    .from("fb_orders")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("source", "guest_room")
    .in("status", [...OPEN_STATUSES])
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) {
    // Before the room-service migrations there are no guest orders to show.
    if (!/source|column/i.test(error.message)) console.warn("[room orders] queue not read", error.message);
    return [];
  }
  const ids = (idRows ?? []).map((r) => r.id as string);
  if (!ids.length) return [];

  const orders = await loadOrders(db, tenantId, { ids, limit: 100 });
  const stayIds = [...new Set(orders.map((o) => o.reservation_id).filter(Boolean))] as string[];
  const roomIds = [...new Set(orders.map((o) => o.room_unit_id).filter(Boolean))] as string[];

  const [staysRes, rooms, folioSettings] = await Promise.all([
    stayIds.length
      ? db
          .schema("hotel")
          .from("reservations")
          .select("id,status,credit_limit,no_room_charges,reservation_guests(is_primary,guests(first_name,last_name))")
          .eq("tenant_id", tenantId)
          .in("id", stayIds)
      : Promise.resolve({ data: [] as StayRow[] }),
    loadRooms(db, tenantId, roomIds),
    getTenantFolioSettings(db, tenantId),
  ]);
  const stays = new Map(((staysRes.data ?? []) as StayRow[]).map((s) => [s.id, s]));

  // Room orders count against the limit before they reach the bill (they post at delivery).
  const pendingByStay = new Map<string, number>();
  for (const o of orders) {
    if (o.reservation_id && o.guest_payment === "room" && !o.settled_at) {
      pendingByStay.set(o.reservation_id, roundMoney((pendingByStay.get(o.reservation_id) ?? 0) + o.subtotal));
    }
  }
  const creditByStay = new Map<string, RoomOrderCard["credit"]>();
  await Promise.all(
    stayIds.map(async (id) => {
      const stay = stays.get(id);
      if (!stay) return;
      const lines = await fetchFolioLines(db, tenantId, id);
      const state = creditLimitState(lines, stay.credit_limit != null ? num(stay.credit_limit) : null, folioSettings.defaultCreditLimit);
      creditByStay.set(id, { ...state, pendingRoomOrders: pendingByStay.get(id) ?? 0 });
    }),
  );

  const cards: RoomOrderCard[] = orders.map((order) => {
    const stay = order.reservation_id ? stays.get(order.reservation_id) : undefined;
    const room = order.room_unit_id ? rooms.get(order.room_unit_id) : undefined;
    const roomCode = room?.code ?? order.tab_label?.replace(/^Room\s+/i, "") ?? null;
    return {
      order,
      roomCode,
      extension: room?.extension ?? roomCode,
      guestName: guestName(stay),
      payment: order.guest_payment === "room" ? "room" : "on_delivery",
      cashOnly: stay?.no_room_charges === true,
      inHouse: stay?.status === "checked_in",
      credit: order.reservation_id ? (creditByStay.get(order.reservation_id) ?? null) : null,
      stage: roomOrderStaffStage(order),
    };
  });

  const rank = { waiting: 0, ready: 1, delivered_unpaid: 2, in_kitchen: 3 } as const;
  return cards.sort((a, b) => rank[a.stage] - rank[b.stage] || a.order.created_at.localeCompare(b.order.created_at));
}

async function loadGuestOrder(db: SupabaseClient, tenantId: string, orderId: string): Promise<FbOrderWithItems | Fail> {
  const order = await loadOrderById(db, tenantId, orderId);
  if (!order) return fail(404, "Order not found.");
  if (order.source !== "guest_room") return fail(400, "This isn't an order from a room.");
  return order;
}

const isFail = (v: unknown): v is Fail => typeof v === "object" && v !== null && (v as Fail).ok === false;

// ---------------------------------------------------------------------------------------------
// Accept and decline (RS-6)

export async function acceptRoomOrder(
  db: SupabaseClient,
  input: { tenantId: string; orderId: string; userId: string },
): Promise<{ ok: true; order: FbOrderWithItems | null } | Fail> {
  const order = await loadGuestOrder(db, input.tenantId, input.orderId);
  if (isFail(order)) return order;
  if (order.status === "voided") return fail(409, "This order was declined or cancelled.");
  if (order.guest_accepted_at) return fail(409, "Someone has already accepted this order.");

  if (order.status === "open") {
    const sent = await sendOrderToKitchen(db, input.tenantId, input.orderId, "all");
    if (sent.error) return fail(400, sent.error);
  }
  const now = new Date().toISOString();
  await db.schema("hotel").from("fb_orders").update({ guest_accepted_at: now }).eq("id", input.orderId).eq("tenant_id", input.tenantId).is("guest_accepted_at", null);

  await writeAuditLog({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: "room_order_accepted",
    entityType: "fb_order",
    entityId: input.orderId,
    after: { order_number: order.order_number, room: order.tab_label, waited_minutes: Math.round((Date.now() - new Date(order.created_at).getTime()) / 60_000) },
  }).catch((e) => console.warn("[room orders] audit not written", e));

  return { ok: true, order: await loadOrderById(db, input.tenantId, input.orderId) };
}

/**
 * Turns a room order down. The reason is what the guest reads ("Declined: <reason>"). Once the
 * kitchen has started it is waste, so a manager has to agree, as with any cancelled order.
 */
export async function declineRoomOrder(
  db: SupabaseClient,
  input: { tenantId: string; orderId: string; userId: string; role: string; reason: string; managerPin?: string },
): Promise<{ ok: true } | (Fail & { needsPin?: boolean })> {
  const reason = input.reason.replace(/\s+/g, " ").trim();
  if (!reason) return fail(400, "Give the guest a reason.");
  const order = await loadGuestOrder(db, input.tenantId, input.orderId);
  if (isFail(order)) return order;
  if (order.status === "voided") return fail(409, "This order was already declined or cancelled.");
  if (order.settled_at || order.paid_amount > 0) return fail(409, "This order has been paid, so it can't be declined.");

  const needs = cancelNeeds(dishes(order));
  if (needs.needsManager && !(await verifyManagerPin(db, input.tenantId, input.managerPin, input.role))) {
    return { ...fail(403, input.managerPin ? "That manager PIN isn't right." : "The kitchen has started on this order. A manager needs to approve it."), needsPin: true };
  }

  const voided = await voidFbOrder(db, input.tenantId, input.orderId, reason, input.userId);
  if (voided.error) return fail(400, voided.error);
  await db.schema("hotel").from("fb_orders").update({ guest_rejected_reason: reason }).eq("id", input.orderId).eq("tenant_id", input.tenantId);

  await writeAuditLog({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: "room_order_declined",
    entityType: "fb_order",
    entityId: input.orderId,
    before: { order_number: order.order_number, subtotal: order.subtotal, accepted: Boolean(order.guest_accepted_at) },
    after: { reason, manager_approved: needs.needsManager },
  }).catch((e) => console.warn("[room orders] audit not written", e));
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Delivery and settling (RS-7)

export type RoomOrderSettle = "room" | "cash" | "pos";

export type DeliverResult =
  | { ok: true; order: FbOrderWithItems | null; settled: boolean; changeGiven: number }
  | (Fail & { delivered?: boolean });

/**
 * "Delivered": marks the dishes served, then settles the bill the way the guest chose. A charge to
 * the room is posted to the folio here, never earlier. Pay on delivery records the cash or POS
 * payment the guest made at the door. If settling fails the order stays delivered and unpaid, and
 * pressing again only settles.
 */
export async function deliverRoomOrder(
  db: SupabaseClient,
  input: { tenantId: string; orderId: string; userId: string; settle: RoomOrderSettle; tendered?: number | null },
): Promise<DeliverResult> {
  let order = await loadGuestOrder(db, input.tenantId, input.orderId);
  if (isFail(order)) return order;
  if (order.status === "voided") return fail(409, "This order was declined or cancelled.");
  if (order.status === "closed") return fail(409, "This order is already delivered and paid.");
  if (!order.sent_to_kitchen_at) return fail(409, "Accept the order first.");

  const food = dishes(order);
  const delivered = food.length > 0 && food.every((i) => i.kitchen_status === "served");
  if (!delivered) {
    if (!food.every((i) => i.kitchen_status === "ready" || i.kitchen_status === "served")) {
      return fail(409, "The kitchen hasn't finished all of this order yet.");
    }
    const served = await markFbOrderServed(db, input.tenantId, input.orderId, input.userId);
    if (served.error) return fail(400, served.error);
    order = served.order ?? order;
    await writeAuditLog({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "room_order_delivered",
      entityType: "fb_order",
      entityId: input.orderId,
      after: { order_number: order.order_number, room: order.tab_label, minutes_from_order: Math.round((Date.now() - new Date(order.created_at).getTime()) / 60_000) },
    }).catch((e) => console.warn("[room orders] audit not written", e));
  }

  if (order.settled_at || order.settlement_method) {
    return { ok: true, order: await loadOrderById(db, input.tenantId, input.orderId), settled: true, changeGiven: 0 };
  }

  if (input.settle === "room") {
    if (order.guest_payment !== "room") return { ...fail(400, "The guest chose to pay on delivery. Take cash or POS."), delivered: true };
    if (!order.reservation_id) return { ...fail(400, "This order has no stay to charge. Take cash or POS."), delivered: true };
    const { data: stay } = await db.schema("hotel").from("reservations").select("no_room_charges").eq("tenant_id", input.tenantId).eq("id", order.reservation_id).maybeSingle();
    if (stay?.no_room_charges === true) {
      return { ...fail(400, "This stay is now cash only, so it can't be charged to the room. Take cash or POS."), delivered: true };
    }
    const charged = await chargeFbOrderToRoom(db, { tenantId: input.tenantId, orderId: input.orderId, reservationId: order.reservation_id, postedBy: input.userId });
    if (charged.error) return { ...fail(400, `Delivered, but not charged to the room: ${charged.error} Take cash or POS instead.`), delivered: true };
    return { ok: true, order: await loadOrderById(db, input.tenantId, input.orderId), settled: true, changeGiven: 0 };
  }

  const paid = await settleFbOrderAtOutlet(db, {
    tenantId: input.tenantId,
    orderId: input.orderId,
    method: input.settle,
    tendered: input.settle === "cash" ? (input.tendered ?? null) : null,
    reservationId: order.reservation_id,
    settledBy: input.userId,
  });
  if (paid.error) return { ...fail(400, `Delivered, but the payment wasn't recorded: ${paid.error}`), delivered: true };
  return { ok: true, order: await loadOrderById(db, input.tenantId, input.orderId), settled: Boolean(paid.settled), changeGiven: paid.changeGiven ?? 0 };
}

// ---------------------------------------------------------------------------------------------
// Front desk

/** Room orders nobody has accepted for longer than the hotel should let a guest wait. */
export async function listWaitingRoomOrders(db: SupabaseClient, tenantId: string, now: Date = new Date()): Promise<WaitingRoomOrder[]> {
  const cutoff = new Date(now.getTime() - ROOM_ORDER_WAIT_ALERT_MINUTES * 60_000).toISOString();
  const { data, error } = await db
    .schema("hotel")
    .from("fb_orders")
    .select("id,order_number,room_unit_id,tab_label,created_at,subtotal")
    .eq("tenant_id", tenantId)
    .eq("source", "guest_room")
    .eq("status", "open")
    .is("guest_accepted_at", null)
    .is("sent_to_kitchen_at", null)
    .lte("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(20);
  if (error) return [];
  const rows = (data ?? []) as { id: string; order_number: string; room_unit_id: string | null; tab_label: string | null; created_at: string; subtotal: number | string }[];
  const rooms = await loadRooms(db, tenantId, [...new Set(rows.map((r) => r.room_unit_id).filter(Boolean))] as string[]);
  return rows.map((r) => ({
    id: r.id,
    orderNumber: r.order_number,
    roomCode: (r.room_unit_id ? rooms.get(r.room_unit_id)?.code : null) ?? r.tab_label?.replace(/^Room\s+/i, "") ?? null,
    placedAt: r.created_at,
    total: num(r.subtotal),
  }));
}
