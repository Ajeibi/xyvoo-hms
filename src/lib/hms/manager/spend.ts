import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { attributionOf } from "@/lib/hms/attribution";
import { lookupActorSnapshot, recordAudit } from "@/lib/hms/audit";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import {
  cleanLimits,
  DEFAULT_REPORT_HOUR,
  money,
  overLimit,
  SPEND_LABEL,
  type DetailRow,
  type HeldKind,
  type SpendKind,
  type SpendLimits,
  type SpendRequest,
} from "@/lib/hms/manager/rules";

/*
 * Holding spending until the general manager approves it. A route calls `holdForManager` before it spends:
 * null means carry on, otherwise the action has been kept and nothing was spent. What happens on approval is in
 * execute.ts. Until the migration has run there is nothing to hold in, so everything works as it did before.
 */

export const missingTable = (e: { code?: string } | null) => Boolean(e && (e.code === "42P01" || e.code === "PGRST205"));

export type ManagerSettings = { ready: boolean; limits: SpendLimits; reportHour: number };

export async function loadManagerSettings(service: SupabaseClient, tenantId: string): Promise<ManagerSettings> {
  const { data, error } = await service.schema("hotel").from("manager_settings").select("limits, report_hour").eq("tenant_id", tenantId).maybeSingle();
  // Any other failure must not let spending through: no limits means everything waits.
  if (error && !missingTable(error)) console.warn("[manager settings]", error.message);
  return { ready: !missingTable(error), limits: cleanLimits(data?.limits), reportHour: Number(data?.report_hour ?? DEFAULT_REPORT_HOUR) };
}

/** Whether a purchase of this size must wait for the manager. */
export async function mustAskManager(service: SupabaseClient, tenantId: string, kind: SpendKind, amount: number): Promise<boolean> {
  const s = await loadManagerSettings(service, tenantId);
  return s.ready && overLimit(kind, amount, s.limits);
}

export type Spender = {
  service: SupabaseClient;
  tenant: { id: string; pricing_setup?: unknown };
  user: { id: string };
  role: string;
  departmentRole: string | null;
};

export const isManager = (auth: Pick<Spender, "role" | "departmentRole">) => hasFullHotelAccess(auth.role, auth.departmentRole);

/** Whether the person behind this stamped client is the manager, for code that has no login details of its own. */
export function actorIsManager(service: SupabaseClient, userId: string): boolean {
  const actor = attributionOf(service)?.actor;
  return Boolean(actor && actor.userId === userId && hasFullHotelAccess(actor.role, actor.department));
}

export type HoldInput = {
  kind: HeldKind;
  title: string;
  amount: number;
  currency?: string;
  detail: DetailRow[];
  payload: Record<string, unknown>;
  subject?: string | null;
};
export type Held = { ok: true; id: string; message: string } | { ok: false; error: string };

export async function personName(service: SupabaseClient, tenantId: string, userId: string): Promise<string> {
  const actor = attributionOf(service)?.actor;
  if (actor?.userId === userId && actor.name) return actor.name;
  const snap = await lookupActorSnapshot(service, tenantId, userId).catch(() => null);
  return snap?.name ?? "A member of staff";
}

/** Keeps the action for the manager, or returns null when it may go ahead now. */
export async function holdForManager(auth: Spender, input: HoldInput): Promise<Held | null> {
  if (isManager(auth)) return null;
  if (!(await mustAskManager(auth.service, auth.tenant.id, input.kind, input.amount))) return null;
  const name = await personName(auth.service, auth.tenant.id, auth.user.id);
  const currency = input.currency ?? normalizePricingSetup(auth.tenant.pricing_setup as Parameters<typeof normalizePricingSetup>[0]).currency;
  const { data, error } = await auth.service
    .schema("hotel")
    .from("spend_requests")
    .insert({
      tenant_id: auth.tenant.id,
      kind: input.kind,
      title: input.title.slice(0, 200),
      department: auth.departmentRole,
      amount: input.amount,
      currency,
      detail: input.detail,
      payload: input.payload,
      subject: input.subject ?? null,
      requested_by: auth.user.id,
      requested_by_name: name,
    })
    .select("id")
    .single();
  if (error?.code === "23505") return { ok: false, error: "This is already waiting for the general manager." };
  if (error || !data) return { ok: false, error: "Couldn't send this to the general manager. Nothing was recorded. Try again." };
  const id = data.id as string;
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "spend_approval_requested", entityType: "spend_request", entityId: id, after: { kind: input.kind, title: input.title, amount: input.amount } });
  await sendAlert({
    tenantId: auth.tenant.id,
    type: "spend_approval_needed",
    title: `Approve ${money(input.amount, currency)}: ${SPEND_LABEL[input.kind].toLowerCase()}`,
    body: `${name} asks for ${money(input.amount, currency)}. ${input.title}`,
    severity: "warning",
    entityType: "spend_request",
    entityId: id,
  });
  return { ok: true, id, message: "Sent to the general manager. Nothing is recorded until they approve it." };
}

const COLUMNS = "id, kind, title, department, amount, currency, detail, status, error, requested_by, requested_by_name, decided_by_name, decided_at, decision_note, created_at";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function mapRequest(r: any): SpendRequest {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    department: r.department,
    amount: Number(r.amount) || 0,
    currency: r.currency,
    detail: Array.isArray(r.detail) ? r.detail : [],
    status: r.status,
    error: r.error,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name,
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    createdAt: r.created_at,
  };
}

/** Open requests first (every one), then the latest decided ones. `userId` limits it to one person's own. */
export async function listSpendRequests(service: SupabaseClient, tenantId: string, userId?: string): Promise<{ open: SpendRequest[]; decided: SpendRequest[]; ready: boolean }> {
  const base = () => {
    const q = service.schema("hotel").from("spend_requests").select(COLUMNS).eq("tenant_id", tenantId);
    return userId ? q.eq("requested_by", userId) : q;
  };
  const [open, decided] = await Promise.all([
    base().in("status", ["pending", "processing"]).order("created_at", { ascending: true }).limit(200),
    base().in("status", ["approved", "rejected", "cancelled", "failed"]).order("created_at", { ascending: false }).limit(40),
  ]);
  return { open: (open.data ?? []).map(mapRequest), decided: (decided.data ?? []).map(mapRequest), ready: !missingTable(open.error) };
}

/** How many things wait for the manager: held spending, purchase orders and supplier bills. */
export async function countWaiting(service: SupabaseClient, tenantId: string): Promise<number> {
  const h = service.schema("hotel");
  const counts = await Promise.all([
    h.from("spend_requests").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "pending"),
    h.from("purchase_orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "pending_approval"),
    h.from("vendor_bills").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "pending_approval"),
  ]);
  return counts.reduce((s, r) => s + (r.count ?? 0), 0);
}

/** The latest request about one record (a pay run), or null. */
export async function latestRequestFor(service: SupabaseClient, tenantId: string, kind: HeldKind, subject: string): Promise<{ status: SpendRequest["status"]; decisionNote: string | null; payload: Record<string, unknown> } | null> {
  const { data } = await service
    .schema("hotel")
    .from("spend_requests")
    .select("status, decision_note, payload")
    .eq("tenant_id", tenantId)
    .eq("kind", kind)
    .eq("subject", subject)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? { status: data.status, decisionNote: data.decision_note, payload: (data.payload ?? {}) as Record<string, unknown> } : null;
}
