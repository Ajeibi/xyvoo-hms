import type { SupabaseClient } from "@supabase/supabase-js";
import type { GuestServicesRoleCapabilities } from "@/lib/hms/guest-services-rbac";
import { hasRecentNotification } from "@/lib/hms/arrivals-alerts";
import { notifySlaBreach } from "@/lib/hms/notification-rules";

export const GUEST_SERVICE_CATEGORIES = [
  "housekeeping",
  "laundry",
  "food_beverage",
  "concierge",
  "maintenance",
  "security",
  "spa",
  "transportation",
  "special",
  "other",
] as const;

export type GuestServiceCategory = (typeof GUEST_SERVICE_CATEGORIES)[number];

/** The real routing targets for a guest request. Front Desk now picks this directly at
 * creation time instead of relying on a tenant-configured category→department mapping. */
export const GUEST_REQUEST_DEPARTMENTS = [
  "front_desk",
  "housekeeping",
  "laundry",
  "maintenance",
  "concierge",
  "security",
  "food_beverage",
] as const;
export type GuestRequestDepartment = (typeof GUEST_REQUEST_DEPARTMENTS)[number];

export const GUEST_REQUEST_DEPARTMENT_LABELS: Record<string, string> = {
  front_desk: "Front desk",
  housekeeping: "Housekeeping",
  laundry: "Laundry",
  maintenance: "Maintenance",
  concierge: "Concierge",
  security: "Security",
  food_beverage: "F&B",
};

export const GUEST_REQUEST_STATUSES = [
  "pending",
  "assigned",
  "in_progress",
  "waiting",
  "completed",
  "cancelled",
  "escalated",
] as const;

export type GuestRequestStatus = (typeof GUEST_REQUEST_STATUSES)[number];

export const GUEST_REQUEST_PRIORITIES = ["low", "normal", "high", "urgent", "vip"] as const;
export type GuestRequestPriority = (typeof GUEST_REQUEST_PRIORITIES)[number];

export type GuestRequestRow = {
  id: string;
  reservationId: string;
  roomUnitId: string | null;
  requestType: string;
  serviceCategory: string;
  details: string | null;
  department: string;
  status: string;
  priority: string;
  notes: string | null;
  assignedUserId: string | null;
  /** Display name from profiles when assigned. */
  assignedStaffName: string | null;
  assignedAt: string | null;
  expectedCompletedAt: string | null;
  completedAt: string | null;
  billable: boolean;
  serviceAmount: number | null;
  folioLineId: string | null;
  isVipSnapshot: boolean;
  createdAt: string;
  updatedAt: string;
  confirmationCode: string | null;
  guestName: string | null;
  guestPhone: string | null;
  roomCode: string | null;
  reservationStatus: string | null;
  /** The Maintenance work order this repair request became (MX-4), if any. */
  workOrderId: string | null;
  workOrderNumber: string | null;
  workOrderStatus: string | null;
};

export type GuestServicesSummary = {
  active: number;
  pending: number;
  completedToday: number;
  /** Non-terminal rows with priority urgent (excludes VIP-only snapshot without urgent priority). */
  urgentPriority: number;
  /** Non-terminal rows with VIP priority or VIP snapshot on reservation. */
  vipLine: number;
  /** Combined urgent-or-VIP signal (same as former single urgent count). */
  urgent: number;
  delayed: number;
  billablePending: number;
};

export type GuestServicesListPayload = {
  requests: GuestRequestRow[];
  summary: GuestServicesSummary;
};

export function defaultDepartmentForCategory(category: string): string {
  const c = category as GuestServiceCategory;
  const map: Record<string, string> = {
    housekeeping: "housekeeping",
    laundry: "laundry",
    food_beverage: "food_beverage",
    concierge: "concierge",
    maintenance: "maintenance",
    security: "security",
    spa: "front_desk",
    transportation: "concierge",
    special: "front_desk",
    other: "front_desk",
  };
  return map[c] ?? "front_desk";
}

export function slaMinutesForDepartment(department: string): number {
  /** Default SLA minutes by department. Automated SLA-breach pushes are deferred (use cron/Edge Function + emitNotification). */
  const map: Record<string, number> = {
    front_desk: 60,
    housekeeping: 30,
    laundry: 120,
    food_beverage: 45,
    concierge: 60,
    maintenance: 30,
    security: 15,
  };
  return map[department] ?? 60;
}

export function computeExpectedCompletedIso(createdAtIso: string, department: string): string {
  const d = new Date(createdAtIso);
  d.setMinutes(d.getMinutes() + slaMinutesForDepartment(department));
  return d.toISOString();
}

export function isTerminalStatus(status: string): boolean {
  return status === "completed" || status === "cancelled";
}

/** A repair: Maintenance does it as a work order, so the order's clock is the request's clock (MX-4).
 * The Front Desk form fills the category with free text, so the team picked counts as much as the category. */
export function isMaintenanceGuestRequest(r: { department?: string | null; serviceCategory?: string | null }): boolean {
  return r.department === "maintenance" || r.serviceCategory === "maintenance";
}

/**
 * Closes a guest request with the same side effects as the Front Desk marking it completed:
 * the status line in its history, the "completed" notification and the audit line.
 * Used when the Maintenance order it became is completed, so it skips the step-by-step status
 * rules (an order can be finished while the request still reads "assigned").
 */
export async function completeGuestRequest(
  service: SupabaseClient,
  params: { tenantId: string; requestId: string; actorUserId: string | null; via?: string; resolution?: string | null },
): Promise<{ error: string | null; completed: boolean }> {
  const { data: existing } = await service
    .schema("hotel")
    .from("guest_requests")
    .select("id,status,request_type")
    .eq("tenant_id", params.tenantId)
    .eq("id", params.requestId)
    .maybeSingle();
  if (!existing) return { error: "Guest request not found.", completed: false };
  const fromStatus = existing.status as string;
  if (isTerminalStatus(fromStatus)) return { error: null, completed: false };

  const nowIso = new Date().toISOString();
  const updates = { status: "completed", completed_at: nowIso, updated_at: nowIso };
  const { error } = await service
    .schema("hotel")
    .from("guest_requests")
    .update(updates)
    .eq("tenant_id", params.tenantId)
    .eq("id", params.requestId);
  if (error) return { error: error.message, completed: false };

  await appendGuestRequestEvent(service, {
    tenantId: params.tenantId,
    guestRequestId: params.requestId,
    action: "status_changed",
    payload: { from: fromStatus, to: "completed", ...(params.via ? { via: params.via } : {}), ...(params.resolution ? { resolution: params.resolution } : {}) },
    actorUserId: params.actorUserId,
  });
  // Imported here, not at the top: front-desk-ops pulls in the server Supabase client.
  const { emitNotification, writeAuditLog } = await import("@/lib/hms/front-desk-ops");
  await emitNotification({
    tenantId: params.tenantId,
    type: "guest_service_completed",
    title: "Guest service completed",
    body: params.via ? `${existing.request_type as string} (fixed by Maintenance, ${params.via})` : `${existing.request_type as string}`,
    severity: "info",
    entityType: "guest_request",
    entityId: params.requestId,
  });
  await writeAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "guest_service_request_updated",
    entityType: "guest_request",
    entityId: params.requestId,
    after: updates,
  });
  return { error: null, completed: true };
}

export function isDelayedRow(expectedCompletedAt: string | null, status: string): boolean {
  if (!expectedCompletedAt || isTerminalStatus(status)) return false;
  return new Date(expectedCompletedAt).getTime() < Date.now();
}

const TRANSITIONS: Record<string, string[]> = {
  pending: ["assigned", "in_progress", "cancelled", "escalated"],
  assigned: ["in_progress", "waiting", "cancelled", "escalated"],
  in_progress: ["waiting", "completed", "cancelled", "escalated"],
  waiting: ["in_progress", "completed", "cancelled", "escalated"],
  completed: [],
  cancelled: [],
  escalated: ["in_progress", "assigned", "completed", "cancelled"],
};

export function canTransitionStatus(from: string, to: string): boolean {
  if (from === to) return true;
  return (TRANSITIONS[from] ?? []).includes(to);
}

type GuestEmbed = { first_name?: string; last_name?: string; phone?: string | null } | null;

function primaryGuestFromEmbeds(
  embeds: { is_primary: boolean; guests: GuestEmbed | GuestEmbed[] | null }[] | null,
): GuestEmbed | undefined {
  const primary = embeds?.find((e) => e.is_primary) ?? embeds?.[0];
  const g = primary?.guests;
  if (g == null) return undefined;
  if (Array.isArray(g)) return g[0] ?? undefined;
  return g;
}

function guestNameFromReservationEmbeds(
  embeds: { is_primary: boolean; guests: GuestEmbed | GuestEmbed[] | null }[] | null,
): string | null {
  const guest = primaryGuestFromEmbeds(embeds);
  if (!guest?.first_name && !guest?.last_name) return null;
  return `${guest.first_name ?? ""} ${guest.last_name ?? ""}`.trim() || null;
}

function guestPhoneFromReservationEmbeds(
  embeds: { is_primary: boolean; guests: GuestEmbed | GuestEmbed[] | null }[] | null,
): string | null {
  const guest = primaryGuestFromEmbeds(embeds);
  const p = guest?.phone;
  if (p == null || String(p).trim() === "") return null;
  return String(p).trim();
}

export async function appendGuestRequestEvent(
  service: SupabaseClient,
  params: {
    tenantId: string;
    guestRequestId: string;
    action: string;
    payload?: Record<string, unknown>;
    actorUserId: string | null;
  },
) {
  await service.schema("hotel").from("guest_request_events").insert({
    tenant_id: params.tenantId,
    guest_request_id: params.guestRequestId,
    action: params.action,
    payload: params.payload ?? {},
    actor_user_id: params.actorUserId,
  });
}

export type GuestServicesListFilters = {
  q?: string;
  status?: string;
  priority?: string;
  department?: string;
  vipOnly?: boolean;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
};

export async function listGuestRequestsForTenant(
  service: SupabaseClient,
  tenantId: string,
  filters: GuestServicesListFilters,
  caps: GuestServicesRoleCapabilities,
): Promise<GuestServicesListPayload> {
  const limit = Math.min(filters.limit ?? 150, 300);
  const baseColumns =
    "id,reservation_id,room_unit_id,request_type,service_category,details,department,status,priority,notes,assigned_user_id,assigned_at,expected_completed_at,completed_at,billable,service_amount,folio_line_id,is_vip_snapshot,created_at,updated_at";

  const runList = (columns: string) => {
    let q = service
      .schema("hotel")
      .from("guest_requests")
      .select(columns)
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (caps.departmentScopes) {
      q = q.in("department", caps.departmentScopes);
    }

    if (filters.status) q = q.eq("status", filters.status);
    if (filters.priority) q = q.eq("priority", filters.priority);
    if (filters.department) q = q.eq("department", filters.department);
    if (filters.vipOnly) q = q.eq("is_vip_snapshot", true);
    if (filters.dateFrom) q = q.gte("created_at", filters.dateFrom);
    if (filters.dateTo) q = q.lte("created_at", filters.dateTo);
    return q;
  };

  // work_order_id comes with the MX-4 migration; until it has run, the list still loads without it.
  let listed = await runList(`${baseColumns},work_order_id`);
  if (listed.error?.code === "42703") listed = await runList(baseColumns);
  const { error } = listed;
  if (error) throw new Error(error.message);
  const rows = (listed.data ?? []) as unknown as Record<string, unknown>[];

  const workOrderIds = [
    ...new Set(rows.map((r) => r.work_order_id as string | null | undefined).filter((x): x is string => Boolean(x))),
  ];
  const workOrderById = new Map<string, { woNumber: string; status: string }>();
  if (workOrderIds.length > 0) {
    const { data: orders } = await service
      .schema("hotel")
      .from("maintenance_work_orders")
      .select("id,wo_number,status")
      .eq("tenant_id", tenantId)
      .in("id", workOrderIds);
    for (const o of orders ?? []) workOrderById.set(o.id as string, { woNumber: o.wo_number as string, status: o.status as string });
  }

  const reservationIds = [...new Set((rows ?? []).map((r) => r.reservation_id as string))];
  const roomUnitIds = [
    ...new Set(
      (rows ?? [])
        .map((r) => r.room_unit_id as string | null)
        .filter((x): x is string => Boolean(x)),
    ),
  ];

  const resById = new Map<
    string,
    {
      confirmation_code: string;
      status: string;
      room_unit_id: string | null;
      vip_flag: boolean | null;
      reservation_guests: {
        is_primary: boolean;
        guests: GuestEmbed | GuestEmbed[] | null;
      }[] | null;
    }
  >();

  if (reservationIds.length > 0) {
    const { data: resRows } = await service
      .schema("hotel")
      .from("reservations")
      .select(
        "id,confirmation_code,status,room_unit_id,vip_flag,reservation_guests(is_primary,guests(first_name,last_name,phone))",
      )
      .eq("tenant_id", tenantId)
      .in("id", reservationIds);

    for (const r of resRows ?? []) {
      resById.set(r.id as string, r as never);
    }
  }

  const roomCodeById = new Map<string, string>();
  if (roomUnitIds.length > 0) {
    const { data: units } = await service
      .schema("hotel")
      .from("room_units")
      .select("id,room_code")
      .eq("tenant_id", tenantId)
      .in("id", roomUnitIds);
    for (const u of units ?? []) roomCodeById.set(u.id as string, u.room_code as string);
  }

  const assigneeIds = [
    ...new Set(
      (rows ?? [])
        .map((r) => r.assigned_user_id as string | null)
        .filter((x): x is string => Boolean(x)),
    ),
  ];
  const staffNameByUserId = new Map<string, string>();
  if (assigneeIds.length > 0) {
    const { data: profiles } = await service
      .from("profiles")
      .select("user_id,contact_name")
      .in("user_id", assigneeIds);
    for (const p of profiles ?? []) {
      staffNameByUserId.set(
        p.user_id as string,
        (p.contact_name as string)?.trim() || "Staff",
      );
    }
  }

  const now = Date.now();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  let mapped: GuestRequestRow[] = (rows ?? []).map((r) => {
    const res = resById.get(r.reservation_id as string);
    const ru = (r.room_unit_id as string | null) ?? res?.room_unit_id ?? null;
    return {
      id: r.id as string,
      reservationId: r.reservation_id as string,
      roomUnitId: ru,
      requestType: r.request_type as string,
      serviceCategory: (r.service_category as string) ?? "special",
      details: (r.details as string | null) ?? null,
      department: r.department as string,
      status: r.status as string,
      priority: (r.priority as string) ?? "normal",
      notes: (r.notes as string | null) ?? null,
      assignedUserId: (r.assigned_user_id as string | null) ?? null,
      assignedStaffName: (() => {
        const uid = r.assigned_user_id as string | null;
        return uid ? staffNameByUserId.get(uid) ?? null : null;
      })(),
      assignedAt: (r.assigned_at as string | null) ?? null,
      expectedCompletedAt: (r.expected_completed_at as string | null) ?? null,
      completedAt: (r.completed_at as string | null) ?? null,
      billable: Boolean(r.billable),
      serviceAmount: r.service_amount != null ? Number(r.service_amount) : null,
      folioLineId: (r.folio_line_id as string | null) ?? null,
      isVipSnapshot: Boolean(r.is_vip_snapshot),
      createdAt: r.created_at as string,
      updatedAt: (r.updated_at as string) ?? (r.created_at as string),
      confirmationCode: res?.confirmation_code ?? null,
      guestName: guestNameFromReservationEmbeds(res?.reservation_guests ?? null),
      guestPhone: guestPhoneFromReservationEmbeds(res?.reservation_guests ?? null),
      roomCode: ru ? roomCodeById.get(ru) ?? null : null,
      reservationStatus: res?.status ?? null,
      workOrderId: (r.work_order_id as string | null | undefined) ?? null,
      workOrderNumber: r.work_order_id ? workOrderById.get(r.work_order_id as string)?.woNumber ?? null : null,
      workOrderStatus: r.work_order_id ? workOrderById.get(r.work_order_id as string)?.status ?? null : null,
    };
  });

  const qq = (filters.q ?? "").trim().toLowerCase();
  if (qq) {
    mapped = mapped.filter(
      (row) =>
        row.requestType.toLowerCase().includes(qq) ||
        (row.confirmationCode?.toLowerCase().includes(qq) ?? false) ||
        (row.guestName?.toLowerCase().includes(qq) ?? false) ||
        (row.roomCode?.toLowerCase().includes(qq) ?? false) ||
        (row.guestPhone?.toLowerCase().includes(qq) ?? false) ||
        (row.assignedStaffName?.toLowerCase().includes(qq) ?? false) ||
        row.id.toLowerCase().includes(qq),
    );
  }

  const summary = computeSummary(mapped, now, startOfDay.getTime());

  // Best-effort, non-blocking — pushes a notification for requests that are currently past
  // their SLA, the same "check lazily whenever the list is fetched, dedupe via a recent-alert
  // window" approach maybeEmitArrivalAlerts already uses. No cron/Edge Function exists in this
  // codebase to do it any other way (see slaMinutesForDepartment's comment on this being deferred).
  void maybeEmitSlaBreachAlerts(service, tenantId, mapped);

  return { requests: mapped, summary };
}

async function maybeEmitSlaBreachAlerts(service: SupabaseClient, tenantId: string, rows: GuestRequestRow[]) {
  for (const row of rows) {
    if (!isDelayedRow(row.expectedCompletedAt, row.status)) continue;
    const alreadyAlerted = await hasRecentNotification(service, tenantId, "guest_request_sla_breach", row.id, 2);
    if (alreadyAlerted) continue;
    const minutesOverdue = Math.round((Date.now() - new Date(row.expectedCompletedAt!).getTime()) / 60000);
    await notifySlaBreach({
      tenantId,
      entityId: row.id,
      department: row.department,
      requestType: row.requestType,
      roomCode: row.roomCode,
      minutesOverdue,
    });
  }
}

function computeSummary(rows: GuestRequestRow[], _now: number, startOfDayMs: number): GuestServicesSummary {
  let active = 0;
  let pending = 0;
  let completedToday = 0;
  let urgentPriority = 0;
  let vipLine = 0;
  let urgent = 0;
  let delayed = 0;
  let billablePending = 0;

  for (const r of rows) {
    const term = isTerminalStatus(r.status);
    if (!term) active += 1;
    if (r.status === "pending") pending += 1;
    if (r.status === "completed" && r.completedAt && new Date(r.completedAt).getTime() >= startOfDayMs) {
      completedToday += 1;
    }
    if (!term && r.priority === "urgent") urgentPriority += 1;
    if (!term && (r.priority === "vip" || r.isVipSnapshot)) vipLine += 1;
    if (!term && (r.priority === "urgent" || r.priority === "vip" || r.isVipSnapshot)) urgent += 1;
    if (isDelayedRow(r.expectedCompletedAt, r.status)) delayed += 1;
    if (r.billable && !r.folioLineId && !term) billablePending += 1;
  }

  return { active, pending, completedToday, urgentPriority, vipLine, urgent, delayed, billablePending };
}

export async function getGuestRequestDetail(
  service: SupabaseClient,
  tenantId: string,
  requestId: string,
  caps: GuestServicesRoleCapabilities,
) {
  const { data: r, error } = await service
    .schema("hotel")
    .from("guest_requests")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", requestId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!r) return null;

  if (caps.departmentScopes && !caps.departmentScopes.includes(r.department as string)) {
    return null;
  }

  const { data: res } = await service
    .schema("hotel")
    .from("reservations")
    .select(
      "id,confirmation_code,status,arrival_at,departure_at,room_unit_id,vip_flag,checked_in_at,reservation_guests(is_primary,guests(first_name,last_name,phone))",
    )
    .eq("tenant_id", tenantId)
    .eq("id", r.reservation_id as string)
    .maybeSingle();

  let roomCode: string | null = null;
  const ru = (r.room_unit_id as string | null) ?? (res?.room_unit_id as string | null);
  if (ru) {
    const { data: u } = await service
      .schema("hotel")
      .from("room_units")
      .select("room_code")
      .eq("tenant_id", tenantId)
      .eq("id", ru)
      .maybeSingle();
    roomCode = (u?.room_code as string) ?? null;
  }

  const { data: noteRows } = await service
    .schema("hotel")
    .from("guest_request_notes")
    .select("id,body,visibility,author_user_id,created_at")
    .eq("tenant_id", tenantId)
    .eq("guest_request_id", requestId)
    .order("created_at", { ascending: true });

  const { data: eventRows } = await service
    .schema("hotel")
    .from("guest_request_events")
    .select("id,action,payload,actor_user_id,created_at")
    .eq("tenant_id", tenantId)
    .eq("guest_request_id", requestId)
    .order("created_at", { ascending: true });

  const requestDept = r.department as string;

  const notes = (noteRows ?? []).filter((n) => {
    if (n.visibility === "manager" && !caps.canViewManagerNotes) return false;
    // Department-scoped notes: only same department as the request, or non–department-scoped readers.
    if (n.visibility === "department") {
      if (caps.departmentScopes && !caps.departmentScopes.includes(requestDept)) return false;
    }
    return true;
  });

  const actorIds = [
    ...new Set(
      (eventRows ?? [])
        .map((e) => e.actor_user_id as string | null)
        .filter((x): x is string => Boolean(x)),
    ),
  ];
  const actorNameById = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: profiles } = await service
      .from("profiles")
      .select("user_id,contact_name")
      .in("user_id", actorIds);
    for (const p of profiles ?? []) {
      actorNameById.set(
        p.user_id as string,
        (p.contact_name as string)?.trim() || "Staff",
      );
    }
  }

  const events = (eventRows ?? []).map((e) => ({
    id: e.id as string,
    action: e.action as string,
    payload: (e.payload as Record<string, unknown>) ?? {},
    actor_user_id: (e.actor_user_id as string | null) ?? null,
    created_at: e.created_at as string,
    actorName:
      e.actor_user_id != null
        ? actorNameById.get(e.actor_user_id as string) ?? "Staff"
        : "System",
  }));

  let workOrder: { id: string; woNumber: string; status: string } | null = null;
  if (r.work_order_id) {
    const { data: wo } = await service
      .schema("hotel")
      .from("maintenance_work_orders")
      .select("id,wo_number,status")
      .eq("tenant_id", tenantId)
      .eq("id", r.work_order_id as string)
      .maybeSingle();
    if (wo) workOrder = { id: wo.id as string, woNumber: wo.wo_number as string, status: wo.status as string };
  }

  return {
    request: r,
    reservation: res,
    roomCode,
    notes,
    events,
    workOrder,
  };
}

export async function resolveReservationIdByCode(
  service: SupabaseClient,
  tenantId: string,
  code: string,
): Promise<string | null> {
  const c = code.trim();
  if (!c) return null;
  const { data: byCode } = await service
    .schema("hotel")
    .from("reservations")
    .select("id")
    .eq("tenant_id", tenantId)
    .ilike("confirmation_code", c)
    .maybeSingle();
  if (byCode?.id) return byCode.id as string;

  const { data: byFolio } = await service
    .schema("hotel")
    .from("reservations")
    .select("id")
    .eq("tenant_id", tenantId)
    .ilike("folio_number", c)
    .maybeSingle();
  return (byFolio?.id as string) ?? null;
}

export type InHouseGuestOption = {
  reservationId: string;
  guestName: string;
  roomCode: string | null;
  confirmationCode: string;
  isOverdue: boolean;
};

type InHouseReservationRow = {
  id: string;
  confirmation_code: string;
  departure_at: string;
  room_unit_id: string | null;
  reservation_guests: {
    is_primary: boolean;
    guests:
      | { first_name: string; last_name: string }
      | { first_name: string; last_name: string }[]
      | null;
  }[] | null;
};

function guestNameForRow(r: InHouseReservationRow) {
  const primary = r.reservation_guests?.find((e) => e.is_primary) ?? r.reservation_guests?.[0];
  const g = primary?.guests;
  const guest = Array.isArray(g) ? g[0] : g;
  return guest ? `${guest.first_name} ${guest.last_name}`.trim() : "Guest";
}

/** Every currently checked-in stay, including guests past their scheduled checkout time
 * (still `status = "checked_in"` until Front Desk actually checks them out). Used to populate
 * guest/room pickers (e.g. the guest-services "new request" dialog) instead of a free-typed code. */
export async function listInHouseGuestsForTenant(
  service: SupabaseClient,
  tenantId: string,
): Promise<InHouseGuestOption[]> {
  const { data: rows } = await service
    .schema("hotel")
    .from("reservations")
    .select(
      "id,confirmation_code,departure_at,room_unit_id,reservation_guests(is_primary,guests(first_name,last_name))",
    )
    .eq("tenant_id", tenantId)
    .eq("status", "checked_in")
    .order("departure_at", { ascending: true })
    .limit(500);

  const reservations = (rows ?? []) as InHouseReservationRow[];
  if (reservations.length === 0) return [];

  const roomUnitIds = [
    ...new Set(
      reservations.map((r) => r.room_unit_id).filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const { data: roomUnits } = roomUnitIds.length
    ? await service.schema("hotel").from("room_units").select("id,room_code").in("id", roomUnitIds)
    : { data: [] as { id: string; room_code: string }[] };
  const roomCodeById = new Map((roomUnits ?? []).map((u) => [u.id as string, u.room_code as string]));

  const now = Date.now();
  const results = reservations.map((r) => ({
    reservationId: r.id,
    guestName: guestNameForRow(r),
    roomCode: r.room_unit_id ? roomCodeById.get(r.room_unit_id) ?? null : null,
    confirmationCode: r.confirmation_code,
    isOverdue: new Date(r.departure_at).getTime() < now,
  }));

  return results.sort((a, b) => (a.roomCode ?? "").localeCompare(b.roomCode ?? ""));
}
