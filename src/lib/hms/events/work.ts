import { listIngredientsForMenuItems } from "@/lib/hms/fb-menu-ingredients";
import { loadGroups } from "@/lib/hms/frontdesk-groups";
import { createRequisition } from "@/lib/hms/inventory-requisitions";
import { createWorkOrder } from "@/lib/hms/maintenance-orders";
import { EventError, check, hotelDb } from "@/lib/hms/events/spaces";
import { confirmEvent, getEvent, logEvent, patchEvent, type EventCtx } from "@/lib/hms/events/bookings";
import { allRows, loadEvents, type EventDetail, type EventRecord, type EventSession, type EventTask } from "@/lib/hms/events/load";
import { EVENT_DEPARTMENTS, EVENT_DEPARTMENT_LABEL, billedGuests, isLiveStage, lineQuantity, localParts, menuPortions, nairaEvent, roundMoney, tasksFor, type EventContact, type EventDepartment, type EventStage, type EventVendor } from "@/lib/hms/events/shared";

/* Everything the working departments do for an event. The sheet they get never carries a price. */

const ROLE_DEPARTMENTS: Record<string, EventDepartment[]> = {
  Events: ["events"],
  "Front Desk": ["frontdesk"],
  Kitchen: ["kitchen"],
  "F&B Staff": ["fb"],
  Housekeeping: ["housekeeping"],
  "Housekeeping Inspector": ["housekeeping"],
  Maintenance: ["maintenance"],
  "Store / Inventory": ["store"],
  Accounts: ["accounts"],
  Cashier: ["accounts"],
};
/** The event departments a person works for. Owners, admins and the Events team work for all of them. */
export function eventDepartmentsFor(p: { role: string; departmentRoles: readonly string[] }): EventDepartment[] {
  if (p.role === "owner" || p.role === "admin" || p.departmentRoles.includes("Events")) return [...EVENT_DEPARTMENTS];
  return [...new Set(p.departmentRoles.flatMap((r) => ROLE_DEPARTMENTS[r] ?? []))];
}

// ---------------------------------------------------------------- the sheet

export type SheetChange = { at: string; detail: string; departments: string[]; version: number; byName: string | null };
export type EventSheet = {
  id: string; code: string; title: string; eventType: string; stage: EventStage; version: number; issuedAt: string | null; startsAt: string | null; endsAt: string | null;
  guests: number; guestsAreFinal: boolean; guestsActual: number | null; ownerName: string | null; notes: string | null; dietaryNotes: string | null;
  sessions: Pick<EventSession, "id" | "hallName" | "title" | "startsAt" | "endsAt" | "setupMinutes" | "cleanupMinutes" | "layout">[];
  menu: { id: string; name: string; portions: number; serveAt: string; notes: string }[];
  /** What to bring out, with quantities and no prices. */
  items: { description: string; quantity: number; unit: string; addedOnDay: boolean }[];
  /** Only for the Events team and the front desk. */
  contacts: EventContact[]; vendors: EventVendor[];
  tasks: EventTask[]; changes: SheetChange[]; seen: { department: string; version: number; byName: string | null; at: string }[];
  /** The newest change that touched each department, to compare with what they have seen. */
  needsSeen: Partial<Record<EventDepartment, number>>;
};

export function toSheet(e: EventDetail, departments: EventDepartment[]): EventSheet {
  const guests = billedGuests(e);
  const people = departments.includes("events") || departments.includes("frontdesk");
  const changes = e.log.filter((l) => l.sheetVersion != null && l.departments.length).map((l) => ({ at: l.at, detail: l.detail ?? "The event sheet changed.", departments: l.departments, version: l.sheetVersion!, byName: l.userName }));
  const needsSeen: EventSheet["needsSeen"] = {};
  for (const d of EVENT_DEPARTMENTS) {
    const last = Math.max(0, ...changes.filter((c) => c.departments.includes(d)).map((c) => c.version));
    if (last) needsSeen[d] = last;
  }
  return {
    id: e.id, code: e.code, title: e.title, eventType: e.eventType, stage: e.stage, version: e.sheetVersion, issuedAt: e.sheetIssuedAt, startsAt: e.startsAt, endsAt: e.endsAt,
    guests, guestsAreFinal: e.guestsFinal != null, guestsActual: e.guestsActual, ownerName: e.ownerName, notes: e.notes, dietaryNotes: e.dietaryNotes,
    sessions: e.sessions.map((s) => ({ id: s.id, hallName: s.hallName, title: s.title, startsAt: s.startsAt, endsAt: s.endsAt, setupMinutes: s.setupMinutes, cleanupMinutes: s.cleanupMinutes, layout: s.layout })),
    menu: e.menu.map((m) => ({ id: m.id, name: m.name, portions: menuPortions(m, guests), serveAt: m.serveAt, notes: m.notes })).sort((a, b) => a.serveAt.localeCompare(b.serveAt)),
    // A package is named only when nothing is listed under it: nobody can carry "a package".
    items: e.lines.filter((l) => l.kind === "extra" || l.kind === "included" || (l.kind === "package" && !e.lines.some((x) => x.kind === "included"))).map((l) => ({ description: l.description, quantity: lineQuantity(l, guests), unit: l.unit, addedOnDay: l.addedOnDay })),
    contacts: people ? e.contacts : [], vendors: people ? e.vendors : e.vendors.map((v) => ({ ...v, phone: "" })),
    tasks: e.tasks.filter((t) => departments.includes(t.department as EventDepartment)), changes, seen: e.seen, needsSeen,
  };
}

export type SheetListItem = { id: string; code: string; title: string; eventType: string; stage: EventStage; startsAt: string | null; endsAt: string | null; halls: string[]; guests: number; unseen: EventDepartment[]; tasksLeft: number; tasksLate: number };

/** Confirmed events from yesterday on, with what each department still has to look at or do. */
export async function sheetList(ctx: Pick<EventCtx, "db" | "tenantId">, departments: EventDepartment[]): Promise<SheetListItem[]> {
  const h = hotelDb(ctx.db);
  const events = (await loadEvents(ctx.db, ctx.tenantId, { stages: ["confirmed", "in_progress", "finished"] })).sort((a, b) => (a.startsAt ?? "").localeCompare(b.startsAt ?? ""));
  if (!events.length) return [];
  const ids = events.map((e) => e.id);
  const pages = Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ids.slice(i * 50, i * 50 + 50));
  const parts = await Promise.all(
    pages.map((some) =>
      Promise.all([
        h.from("event_tasks").select("event_id,department,due_at").eq("tenant_id", ctx.tenantId).in("event_id", some).is("done_at", null).limit(1000),
        h.from("event_log").select("event_id,departments,sheet_version").eq("tenant_id", ctx.tenantId).in("event_id", some).not("sheet_version", "is", null).order("sheet_version", { ascending: false }).limit(1000),
        h.from("event_sheet_seen").select("event_id,department,version").eq("tenant_id", ctx.tenantId).in("event_id", some).order("version", { ascending: false }).limit(1000),
      ]),
    ),
  );
  for (const [t, l, s] of parts) check(t.error ?? l.error ?? s.error, "The event sheets couldn't be loaded.");
  const tasks = parts.flatMap(([t]) => (t.data ?? []) as { event_id: string; department: string; due_at: string | null }[]);
  const log = parts.flatMap(([, l]) => (l.data ?? []) as { event_id: string; departments: string[]; sheet_version: number }[]);
  const seen = parts.flatMap(([, , s]) => (s.data ?? []) as { event_id: string; department: string; version: number }[]);
  const now = Date.now();
  return events.map((e) => {
    const mine = tasks.filter((t) => t.event_id === e.id && departments.includes(t.department as EventDepartment));
    const newest = (d: string) => Math.max(0, ...log.filter((l) => l.event_id === e.id && l.departments.includes(d)).map((l) => l.sheet_version));
    const looked = (d: string) => Math.max(0, ...seen.filter((s) => s.event_id === e.id && s.department === d).map((s) => s.version));
    return {
      id: e.id, code: e.code, title: e.title, eventType: e.eventType, stage: e.stage, startsAt: e.startsAt, endsAt: e.endsAt, halls: [...new Set(e.sessions.map((s) => s.hallName))], guests: billedGuests(e),
      unseen: departments.filter((d) => newest(d) > looked(d)), tasksLeft: mine.length, tasksLate: mine.filter((t) => t.due_at && Date.parse(t.due_at) < now).length,
    };
  });
}

/** "Seen" by one person counts for the whole department, with the name kept. */
export async function markSeen(ctx: EventCtx, eventId: string, departments: EventDepartment[]): Promise<void> {
  const e = await getEvent(ctx, eventId);
  if (!ctx.user || !departments.length || !e.sheetVersion) return;
  check((await hotelDb(ctx.db).from("event_sheet_seen").upsert(
    departments.map((department) => ({ tenant_id: ctx.tenantId, event_id: eventId, department, version: e.sheetVersion, seen_by: ctx.user!.id, seen_by_name: ctx.user!.name })),
    { onConflict: "event_id,department,version", ignoreDuplicates: true },
  )).error);
}

// ---------------------------------------------------------------- tasks

/** The normal list for this kind of event. Added once, when it is confirmed. */
async function addStandardTasks(ctx: EventCtx, e: EventRecord): Promise<void> {
  const h = hotelDb(ctx.db);
  const { count, error } = await h.from("event_tasks").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenantId).eq("event_id", e.id);
  check(error);
  if (count || !e.startsAt) return;
  const start = Date.parse(e.startsAt);
  const rows = tasksFor(ctx.settings.taskLists, e.eventType).map((t) => ({ tenant_id: ctx.tenantId, event_id: e.id, department: t.department, title: t.title, due_at: new Date(start - t.hoursBefore * 3_600_000).toISOString(), created_by: ctx.user?.id ?? null }));
  if (rows.length) check((await h.from("event_tasks").insert(rows)).error);
}

export async function confirmWithTasks(ctx: EventCtx, eventId: string, pin?: string) {
  const result = await confirmEvent(ctx, eventId, pin);
  // The event is confirmed whatever happens to the task list, and tasks can be added by hand.
  try {
    await addStandardTasks(ctx, await getEvent(ctx, eventId));
  } catch (e) {
    console.error("[events] tasks", e instanceof Error ? e.message : e);
  }
  return result;
}

export async function addTask(ctx: EventCtx, eventId: string, p: { department: EventDepartment; title: string; dueAt: string | null; assignedTo?: string | null; assignedName?: string | null }): Promise<void> {
  const e = await getEvent(ctx, eventId);
  if (e.stage === "closed" || e.stage === "cancelled" || e.stage === "lost") throw new EventError("This event has ended.", 409);
  if (!p.title.trim()) throw new EventError("Say what has to be done.");
  check((await hotelDb(ctx.db).from("event_tasks").insert({ tenant_id: ctx.tenantId, event_id: eventId, department: p.department, title: p.title.trim(), due_at: p.dueAt, assigned_to: p.assignedTo ?? null, assigned_name: p.assignedName?.trim() || null, created_by: ctx.user?.id ?? null })).error);
  await logEvent(ctx, e, { action: "task_added", detail: `New task: ${p.title.trim()}`, departments: [p.department] });
}

export async function setTaskDone(ctx: EventCtx, eventId: string, taskId: string, done: boolean, departments: EventDepartment[]): Promise<void> {
  const { data, error } = await hotelDb(ctx.db).from("event_tasks")
    .update({ done_at: done ? new Date().toISOString() : null, done_by: done ? (ctx.user?.id ?? null) : null, done_by_name: done ? (ctx.user?.name ?? null) : null })
    .eq("tenant_id", ctx.tenantId).eq("event_id", eventId).eq("id", taskId).in("department", departments).select("id");
  check(error);
  if (!data?.length) throw new EventError("That task was not found, or belongs to another department.", 404);
}

export async function removeTask(ctx: EventCtx, eventId: string, taskId: string): Promise<void> {
  check((await hotelDb(ctx.db).from("event_tasks").delete().eq("tenant_id", ctx.tenantId).eq("event_id", eventId).eq("id", taskId).is("done_at", null)).error);
}

/** Sends a maintenance task to Maintenance as a work order, once. */
export async function taskToWorkOrder(ctx: EventCtx, eventId: string, taskId: string): Promise<string> {
  const e = await getEvent(ctx, eventId);
  const task = e.tasks.find((t) => t.id === taskId);
  if (!task || task.department !== "maintenance") throw new EventError("Only a maintenance task can be a work order.");
  if (task.workOrderId) return task.workOrderId;
  const made = await createWorkOrder(ctx.db, {
    tenantId: ctx.tenantId, title: `${e.code}: ${task.title}`.slice(0, 200), description: `For the event "${e.title}".`, locationText: [...new Set(e.sessions.map((s) => s.hallName))].join(", ") || null,
    externalRef: `event-task:${task.id}`, reportedByName: ctx.user?.name ?? null, actor: { userId: ctx.user?.id ?? null, name: ctx.user?.name ?? null },
  });
  if (made.error || !made.workOrder) throw new EventError(made.error ?? "The work order couldn't be made.");
  // Due when the event needs it: the usual repair time would make it late weeks before the event.
  if (task.dueAt && task.dueAt > new Date().toISOString()) check((await hotelDb(ctx.db).from("maintenance_work_orders").update({ sla_due_at: task.dueAt }).eq("id", made.workOrder.id).eq("tenant_id", ctx.tenantId)).error);
  check((await hotelDb(ctx.db).from("event_tasks").update({ work_order_id: made.workOrder.id }).eq("id", taskId).eq("tenant_id", ctx.tenantId)).error);
  return made.workOrder.id;
}

// ---------------------------------------------------------------- stock

export type StockNeed = { itemId: string; name: string; unit: string; needed: number; requested: number };

/** Ingredients for the menu, from the recipes, less what was already asked for this event. */
export async function stockNeeds(ctx: Pick<EventCtx, "db" | "tenantId">, e: EventRecord): Promise<{ needs: StockNeed[]; noRecipe: string[]; requests: { id: string; number: string; status: string; at: string }[]; locations: { id: string; name: string }[] }> {
  const h = hotelDb(ctx.db);
  const guests = billedGuests(e);
  const dishes = e.menu.filter((m) => m.menuItemId);
  const [recipes, requests, places] = await Promise.all([
    listIngredientsForMenuItems(ctx.db, ctx.tenantId, [...new Set(dishes.map((m) => m.menuItemId!))]),
    h.from("inventory_requisitions").select("id,requisition_number,status,created_at").eq("tenant_id", ctx.tenantId).eq("event_id", e.id).order("created_at"),
    h.from("inventory_locations").select("id,name").eq("tenant_id", ctx.tenantId).eq("is_active", true).order("name"),
  ]);
  check(requests.error ?? places.error, "The stock for this event couldn't be worked out.");
  const need = new Map<string, number>();
  for (const m of dishes) for (const i of recipes.get(m.menuItemId!) ?? []) need.set(i.inventory_item_id, (need.get(i.inventory_item_id) ?? 0) + i.qty_per_serving * menuPortions(m, guests));
  const open = ((requests.data ?? []) as { id: string; requisition_number: string; status: string; created_at: string }[]);
  const live = open.filter((r) => r.status !== "rejected" && r.status !== "cancelled").map((r) => r.id);
  const asked = new Map<string, number>();
  if (live.length) {
    const { data, error } = await h.from("inventory_requisition_lines").select("item_id,qty_requested").eq("tenant_id", ctx.tenantId).in("requisition_id", live);
    check(error);
    for (const l of (data ?? []) as { item_id: string; qty_requested: number }[]) asked.set(l.item_id, (asked.get(l.item_id) ?? 0) + Number(l.qty_requested));
  }
  const { data: items, error } = need.size ? await h.from("inventory_items").select("*").eq("tenant_id", ctx.tenantId).in("id", [...need.keys()]) : { data: [], error: null };
  check(error);
  return {
    needs: ((items ?? []) as Record<string, unknown>[]).map((i) => ({ itemId: i.id as string, name: String(i.name ?? "Item"), unit: String(i.unit_of_measure ?? ""), needed: Math.round((need.get(i.id as string) ?? 0) * 1000) / 1000, requested: asked.get(i.id as string) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name)),
    noRecipe: e.menu.filter((m) => !m.menuItemId || !(recipes.get(m.menuItemId)?.length)).map((m) => m.name),
    requests: open.map((r) => ({ id: r.id, number: r.requisition_number, status: r.status, at: r.created_at })),
    locations: (places.data ?? []) as { id: string; name: string }[],
  };
}

export async function requestStock(ctx: EventCtx, eventId: string, p: { fromLocationId: string; lines: { itemId: string; qty: number }[] }): Promise<string> {
  const e = await getEvent(ctx, eventId);
  if (!isLiveStage(e.stage)) throw new EventError("Stock is asked for once the event is confirmed.", 409);
  const lines = p.lines.filter((l) => l.qty > 0);
  const when = e.startsAt ? localParts(e.startsAt, ctx.timeZone).date : "";
  const { requisition, error } = await createRequisition(ctx.db, { tenantId: ctx.tenantId, requestingDepartment: "Events", fromLocationId: p.fromLocationId, requestedBy: ctx.user!.id, notes: `${e.code} ${e.title}${when ? `, ${when}` : ""}`, lines });
  if (error || !requisition) throw new EventError(error ?? "The request couldn't be made.");
  const id = (requisition as { id: string }).id;
  check((await hotelDb(ctx.db).from("inventory_requisitions").update({ event_id: eventId }).eq("tenant_id", ctx.tenantId).eq("id", id)).error);
  await logEvent(ctx, e, { action: "stock_requested", detail: `Stock request with ${lines.length} item${lines.length === 1 ? "" : "s"} sent to the store.`, departments: ["store"] });
  return id;
}

// ---------------------------------------------------------------- costs

export const COST_KINDS = ["food", "stock", "staff", "diesel", "hired", "repair", "other"] as const;
export async function addCost(ctx: EventCtx, eventId: string, p: { kind: (typeof COST_KINDS)[number]; description: string; amount: number }): Promise<void> {
  const e = await getEvent(ctx, eventId);
  if (!isLiveStage(e.stage) && e.stage !== "closed") throw new EventError("Costs are added once the event is confirmed.", 409);
  if (!p.description.trim()) throw new EventError("Say what the cost was for.");
  check((await hotelDb(ctx.db).from("event_costs").insert({ tenant_id: ctx.tenantId, event_id: eventId, kind: p.kind, description: p.description.trim(), amount: roundMoney(p.amount), created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null })).error);
  await logEvent(ctx, e, { action: "cost_added", detail: `${p.description.trim()}: ${nairaEvent(p.amount)}` });
}
export async function removeCost(ctx: EventCtx, eventId: string, costId: string): Promise<void> {
  const e = await getEvent(ctx, eventId);
  const c = e.costs.find((x) => x.id === costId);
  if (!c) throw new EventError("That cost was not found.", 404);
  check((await hotelDb(ctx.db).from("event_costs").delete().eq("tenant_id", ctx.tenantId).eq("id", costId)).error);
  await logEvent(ctx, e, { action: "cost_removed", detail: `${c.description}: ${nairaEvent(c.amount)}` });
}

/** What the store issued on each event's requests, at the cost it had when it left the shelf. */
export async function issuedStockCost(ctx: Pick<EventCtx, "db" | "tenantId">, eventIds: string[]): Promise<Map<string, { cost: number; unpriced: number }>> {
  const h = hotelDb(ctx.db);
  const out = new Map<string, { cost: number; unpriced: number }>();
  for (let i = 0; i < eventIds.length; i += 50) {
    const some = eventIds.slice(i, i + 50);
    const reqs = await allRows((from, to) => h.from("inventory_requisitions").select("id,event_id").eq("tenant_id", ctx.tenantId).in("event_id", some).order("id").range(from, to));
    const eventOf = new Map(reqs.map((r) => [r.id as string, r.event_id as string]));
    const ids = [...eventOf.keys()];
    for (let j = 0; j < ids.length; j += 50) {
      const moves = await allRows((from, to) => h.from("inventory_stock_movements").select("id,qty,unit_cost_at_movement,reference_id").eq("tenant_id", ctx.tenantId).eq("reference_type", "requisition").in("reference_id", ids.slice(j, j + 50)).order("id").range(from, to));
      for (const m of moves) {
        const eventId = eventOf.get(m.reference_id as string)!;
        const now = out.get(eventId) ?? { cost: 0, unpriced: 0 };
        // Issues are negative in the stock book, and returns are positive.
        const each = Number(m.unit_cost_at_movement ?? 0);
        out.set(eventId, { cost: roundMoney(now.cost - Number(m.qty) * each), unpriced: now.unpriced + (each > 0 ? 0 : 1) });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- rooms

export type EventRooms = {
  groupId: string; name: string; paidBy: EventRecord["roomsPaidBy"]; arrivalAt: string | null; departureAt: string | null;
  rooms: { reservationId: string; code: string; guestName: string; roomCode: string | null; status: string; balance: number; organiserPays: boolean }[];
  /** Left to pay on the rooms the organiser covers. It stays on the room bills; the statement only adds it up. */
  organiserOwes: number;
};
export async function eventRooms(ctx: Pick<EventCtx, "db" | "tenantId">, e: EventRecord): Promise<EventRooms | null> {
  if (!e.roomGroupId) return null;
  const [g] = await loadGroups(ctx.db, ctx.tenantId, e.roomGroupId);
  if (!g) return null;
  const pays = (id: string) => e.roomsPaidBy === "organiser" || (e.roomsPaidBy === "some" && e.organiserRoomIds.includes(id));
  const rooms = g.members.map((m) => ({ reservationId: m.reservationId, code: m.confirmationCode, guestName: m.guestName, roomCode: m.roomCode, status: m.status, balance: m.balance, organiserPays: pays(m.reservationId) }));
  return { groupId: g.id, name: g.name, paidBy: e.roomsPaidBy, arrivalAt: g.arrivalAt, departureAt: g.departureAt, rooms, organiserOwes: roundMoney(rooms.filter((r) => r.organiserPays && r.status !== "cancelled").reduce((s, r) => s + r.balance, 0)) };
}

export async function linkRooms(ctx: EventCtx, eventId: string, p: { groupId: string | null; paidBy: "organiser" | "some" | "guests"; organiserRoomIds: string[] }): Promise<void> {
  const e = await getEvent(ctx, eventId);
  if (e.stage === "lost" || e.stage === "cancelled" || e.stage === "closed") throw new EventError("This event has ended.", 409);
  if (p.groupId) {
    const { data } = await hotelDb(ctx.db).from("group_bookings").select("id").eq("tenant_id", ctx.tenantId).eq("id", p.groupId).maybeSingle();
    if (!data) throw new EventError("That group booking was not found.", 404);
  }
  await patchEvent(ctx, eventId, { room_group_id: p.groupId, rooms_paid_by: p.paidBy, organiser_room_ids: p.groupId && p.paidBy === "some" ? p.organiserRoomIds : [] });
  await logEvent(ctx, e, { action: "rooms", detail: p.groupId ? "A group of rooms is linked to this event." : "The rooms are no longer linked.", departments: ["frontdesk"] });
}

export const departmentNames = (list: string[]) => list.map((d) => EVENT_DEPARTMENT_LABEL[d as EventDepartment] ?? d).join(", ");
