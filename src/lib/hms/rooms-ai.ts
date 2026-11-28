import type { SupabaseClient } from "@supabase/supabase-js";
import { getActiveBlocksForRooms } from "@/lib/hms/rooms-ops";
import { mapRoomReadiness } from "@/lib/hms/arrivals-room";
import { getMaintenanceSettings } from "@/lib/hms/maintenance-settings";
import {
  OPEN_STATUSES,
  WO_PRIORITIES,
  isOverdue,
  type WoPriority,
  type WoStatus,
} from "@/lib/hms/maintenance-shared";

export type RoomSuggestion = {
  roomUnitId: string;
  roomCode: string;
  floor: number;
  score: number;
  reasons: string[];
};

export type MaintenanceInsight = {
  roomUnitId: string;
  roomCode: string;
  severity: "low" | "medium" | "high";
  summary: string;
  signals: string[];
  /** Open Maintenance work orders for the room, plus how many orders it had in the last 90 days. */
  workOrders: {
    open: number;
    topPriority: WoPriority | null;
    overdue: boolean;
    last90Days: number;
    repeatFault: boolean;
  } | null;
};

/** One open work order as the Front Desk sees it on the room sheet. */
export type RoomOpenWorkOrder = {
  id: string;
  woNumber: string;
  title: string;
  priority: WoPriority;
  status: WoStatus;
  slaDueAt: string | null;
  overdue: boolean;
  createdAt: string;
};

const PRIORITY_RANK: Record<WoPriority, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

function higherPriority(a: WoPriority | null, b: WoPriority): WoPriority {
  return a && PRIORITY_RANK[a] >= PRIORITY_RANK[b] ? a : b;
}

function asPriority(v: unknown): WoPriority {
  return (WO_PRIORITIES as readonly string[]).includes(String(v)) ? (v as WoPriority) : "normal";
}

/** The room's open work orders, most pressing first. */
export async function listOpenWorkOrdersForRoom(
  supabase: SupabaseClient,
  tenantId: string,
  roomUnitId: string,
): Promise<RoomOpenWorkOrder[]> {
  const { data } = await supabase
    .schema("hotel")
    .from("maintenance_work_orders")
    .select("id,wo_number,title,priority,status,sla_due_at,created_at")
    .eq("tenant_id", tenantId)
    .eq("room_unit_id", roomUnitId)
    .in("status", OPEN_STATUSES);
  const now = new Date();
  return (data ?? [])
    .map((r) => {
      const status = r.status as WoStatus;
      const slaDueAt = (r.sla_due_at as string | null) ?? null;
      return {
        id: r.id as string,
        woNumber: r.wo_number as string,
        title: r.title as string,
        priority: asPriority(r.priority),
        status,
        slaDueAt,
        overdue: isOverdue({ status, slaDueAt }, now),
        createdAt: r.created_at as string,
      };
    })
    .sort(
      (a, b) =>
        PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
        Number(b.overdue) - Number(a.overdue) ||
        (a.slaDueAt ?? "").localeCompare(b.slaDueAt ?? ""),
    );
}

export function scoreRoomForReservation(params: {
  room: { id: string; roomCode: string; floor: number; roomTypeCode: string };
  reservation: { room_type_code: string | null; isVip?: boolean; floorPreference?: number | null };
  readiness: string;
  hasHardBlock: boolean;
  occupied: boolean;
  /** Highest priority among the room's open Maintenance work orders, if any. */
  openWorkOrderPriority?: WoPriority | null;
}): RoomSuggestion | null {
  if (params.occupied || params.hasHardBlock) return null;
  if (
    params.reservation.room_type_code &&
    params.room.roomTypeCode !== params.reservation.room_type_code
  ) {
    return null;
  }

  let score = 50;
  const reasons: string[] = [];

  if (params.readiness === "ready" || params.readiness === "inspected") {
    score += 30;
    reasons.push("Room is ready");
  } else if (params.readiness === "dirty" || params.readiness === "cleaning") {
    score -= 20;
    reasons.push("Needs cleaning");
  }

  if (params.reservation.isVip) {
    if (params.room.floor >= 3) {
      score += 10;
      reasons.push("Upper floor for VIP");
    }
  }

  if (
    params.reservation.floorPreference != null &&
    params.room.floor === params.reservation.floorPreference
  ) {
    score += 15;
    reasons.push("Matches floor preference");
  }

  // Other factors move a score between 30 and 105. An open high order (-90) puts the room behind every room
  // without one; an open urgent order (-200) puts it behind every high one too, so it comes last.
  if (params.openWorkOrderPriority === "urgent") {
    score -= 200;
    reasons.push("Open urgent work order");
  } else if (params.openWorkOrderPriority === "high") {
    score -= 90;
    reasons.push("Open high-priority work order");
  }

  return {
    roomUnitId: params.room.id,
    roomCode: params.room.roomCode,
    floor: params.room.floor,
    score,
    reasons,
  };
}

export async function suggestRoomsForReservation(
  supabase: SupabaseClient,
  tenantId: string,
  reservationId: string,
): Promise<RoomSuggestion[]> {
  const { data: reservation } = await supabase
    .schema("hotel")
    .from("reservations")
    .select("id,room_type_code,is_vip,guest_embed")
    .eq("tenant_id", tenantId)
    .eq("id", reservationId)
    .maybeSingle();

  if (!reservation) return [];

  const { data: units } = await supabase
    .schema("hotel")
    .from("room_units")
    .select("id,room_code,floor,room_type_code,status")
    .eq("tenant_id", tenantId);

  const ids = (units ?? []).map((u) => u.id);
  const blockMap = await getActiveBlocksForRooms(supabase, tenantId, ids);

  const { data: hkRows } = await supabase
    .schema("hotel")
    .from("housekeeping_tasks")
    .select("room_unit_id,status")
    .eq("tenant_id", tenantId)
    .in("room_unit_id", ids);

  const hkByRoom = new Map((hkRows ?? []).map((h) => [h.room_unit_id, h.status]));

  const { data: occupied } = await supabase
    .schema("hotel")
    .from("reservations")
    .select("room_unit_id")
    .eq("tenant_id", tenantId)
    .eq("status", "checked_in")
    .not("room_unit_id", "is", null);

  const occupiedIds = new Set((occupied ?? []).map((r) => r.room_unit_id));

  // One query for the whole hotel: rooms with an open high or urgent work order.
  const { data: seriousOrders } = await supabase
    .schema("hotel")
    .from("maintenance_work_orders")
    .select("room_unit_id,priority")
    .eq("tenant_id", tenantId)
    .in("status", OPEN_STATUSES)
    .in("priority", ["high", "urgent"])
    .not("room_unit_id", "is", null);

  const orderPriorityByRoom = new Map<string, WoPriority>();
  for (const o of seriousOrders ?? []) {
    const roomId = o.room_unit_id as string;
    orderPriorityByRoom.set(roomId, higherPriority(orderPriorityByRoom.get(roomId) ?? null, asPriority(o.priority)));
  }

  const suggestions: RoomSuggestion[] = [];
  for (const unit of units ?? []) {
    const blocks = blockMap.get(unit.id) ?? [];
    const hardBlock = blocks.some((b) => b.block_type !== "soft");
    const readiness = mapRoomReadiness(unit.status, hkByRoom.get(unit.id));
    const s = scoreRoomForReservation({
      room: {
        id: unit.id,
        roomCode: unit.room_code,
        floor: unit.floor,
        roomTypeCode: unit.room_type_code,
      },
      reservation: {
        room_type_code: reservation.room_type_code,
        isVip: reservation.is_vip,
      },
      readiness,
      hasHardBlock: hardBlock,
      occupied: occupiedIds.has(unit.id),
      openWorkOrderPriority: orderPriorityByRoom.get(unit.id) ?? null,
    });
    if (s) suggestions.push(s);
  }

  return suggestions.sort((a, b) => b.score - a.score).slice(0, 5);
}

export async function getMaintenanceInsights(
  supabase: SupabaseClient,
  tenantId: string,
): Promise<MaintenanceInsight[]> {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();

  const [{ data: units }, { data: incidents }, { data: blocks }, { data: openOrders }, { data: recentOrders }, settings] =
    await Promise.all([
      supabase.schema("hotel").from("room_units").select("id,room_code").eq("tenant_id", tenantId),
      supabase
        .schema("hotel")
        .from("room_incidents")
        .select("room_unit_id,status,created_at")
        .eq("tenant_id", tenantId)
        .gte("created_at", since),
      supabase
        .schema("hotel")
        .from("room_blocks")
        .select("room_unit_id,active")
        .eq("tenant_id", tenantId)
        .eq("active", true),
      supabase
        .schema("hotel")
        .from("maintenance_work_orders")
        .select("room_unit_id,priority,status,sla_due_at")
        .eq("tenant_id", tenantId)
        .in("status", OPEN_STATUSES)
        .not("room_unit_id", "is", null),
      supabase
        .schema("hotel")
        .from("maintenance_work_orders")
        .select("room_unit_id")
        .eq("tenant_id", tenantId)
        .gte("created_at", since)
        .not("room_unit_id", "is", null),
      getMaintenanceSettings(supabase, tenantId),
    ]);

  const incidentCount = new Map<string, number>();
  for (const i of incidents ?? []) {
    if (i.status === "closed") continue;
    incidentCount.set(i.room_unit_id, (incidentCount.get(i.room_unit_id) ?? 0) + 1);
  }

  const blockCount = new Map<string, number>();
  for (const b of blocks ?? []) {
    blockCount.set(b.room_unit_id, (blockCount.get(b.room_unit_id) ?? 0) + 1);
  }

  const now = new Date();
  const openByRoom = new Map<string, { open: number; topPriority: WoPriority | null; overdue: boolean }>();
  for (const o of openOrders ?? []) {
    const roomId = o.room_unit_id as string;
    const cur = openByRoom.get(roomId) ?? { open: 0, topPriority: null, overdue: false };
    cur.open += 1;
    cur.topPriority = higherPriority(cur.topPriority, asPriority(o.priority));
    cur.overdue ||= isOverdue({ status: o.status as WoStatus, slaDueAt: (o.sla_due_at as string | null) ?? null }, now);
    openByRoom.set(roomId, cur);
  }

  // Every order raised for the room in the last 90 days, open or not, counts toward a repeat fault.
  const recentByRoom = new Map<string, number>();
  for (const o of recentOrders ?? []) {
    const roomId = o.room_unit_id as string;
    recentByRoom.set(roomId, (recentByRoom.get(roomId) ?? 0) + 1);
  }

  const insights: MaintenanceInsight[] = [];
  for (const unit of units ?? []) {
    const inc = incidentCount.get(unit.id) ?? 0;
    const blk = blockCount.get(unit.id) ?? 0;
    const open = openByRoom.get(unit.id);
    const last90Days = recentByRoom.get(unit.id) ?? 0;
    const repeatFault = last90Days >= settings.repeatFaultThreshold;
    if (inc === 0 && blk === 0 && !open && !repeatFault) continue;

    // Work orders travel in `workOrders`; signals keep the incident and block wording.
    const signals: string[] = [];
    if (inc > 0) signals.push(`${inc} open incident(s)`);
    if (blk > 0) signals.push(`${blk} active block(s)`);

    let severity: MaintenanceInsight["severity"] = "low";
    if (
      inc >= 2 ||
      blk >= 2 ||
      open?.topPriority === "urgent" ||
      open?.overdue ||
      (open?.topPriority === "high" && repeatFault)
    ) {
      severity = "high";
    } else if (inc >= 1 || blk >= 1 || open || repeatFault) {
      severity = "medium";
    }

    insights.push({
      roomUnitId: unit.id,
      roomCode: unit.room_code,
      severity,
      summary: `Room ${unit.room_code} needs attention`,
      signals,
      workOrders:
        open || last90Days > 0
          ? {
              open: open?.open ?? 0,
              topPriority: open?.topPriority ?? null,
              overdue: open?.overdue ?? false,
              last90Days,
              repeatFault,
            }
          : null,
    });
  }

  const order = { high: 0, medium: 1, low: 2 };
  const rank = (i: MaintenanceInsight) => (i.workOrders?.topPriority ? PRIORITY_RANK[i.workOrders.topPriority] : -1);
  return insights.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      rank(b) - rank(a) ||
      Number(b.workOrders?.overdue ?? false) - Number(a.workOrders?.overdue ?? false),
  );
}
