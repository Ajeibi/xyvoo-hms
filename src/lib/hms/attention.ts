import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { recordAudit } from "@/lib/hms/audit";
import {
  ATTENTION_AREA_LABEL,
  ATTENTION_ESCALATED_ALERT,
  ATTENTION_ESCALATE_HOURS,
  attentionAlertType,
  attentionAreaForKind,
  attentionVisibilityFilter,
  canApproveAttention,
  canSeeAttention,
  type AttentionReason,
  type AttentionStatus,
  type AttentionViewer,
} from "@/lib/hms/attention-rules";

/*
 * The "Needs attention" inbox on the server (offline plan OF-5, section 7). runOfflineAction files an item
 * when an action that waited on a device was saved with a flag, refused because someone changed the record
 * first, or refused for its age. The person who made it, their head of department and managers see it, fix
 * it with one tap, and every fix leaves an audit line. Without migration 20270111100000 nothing is filed and
 * the screen is empty: nothing breaks.
 */

export type AttentionItem = {
  id: string;
  kind: string;
  department: string | null;
  reason: AttentionReason;
  message: string;
  record_type: string | null;
  record_ref: string | null;
  client_ref: string | null;
  endpoint: string | null;
  detail: Record<string, unknown>;
  created_by: string | null;
  created_by_name: string | null;
  device_id: string | null;
  offline_at: string | null;
  status: AttentionStatus;
  resolution: string | null;
  resolved_by: string | null;
  resolved_by_name: string | null;
  resolved_at: string | null;
  escalated_at: string | null;
  created_at: string;
};

const table = (service: SupabaseClient) => service.schema("hotel").from("attention_items");

const MISSING_TABLE = (e: { code?: string; message?: string } | null) =>
  Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || /attention_items/.test(e.message ?? "")));

export type NewAttention = {
  tenantId: string;
  kind: string;
  reason: AttentionReason;
  message: string;
  department: string | null;
  recordType?: string | null;
  recordRef?: string | null;
  clientRef?: string | null;
  /** The real path the action was sent to, so a manager's approval can send it again. */
  endpoint?: string | null;
  detail?: Record<string, unknown>;
  createdBy: string | null;
  createdByName: string | null;
  deviceId?: string | null;
  offlineAt?: string | null;
};

/** Files an item (once per action) and tells the person who made it and their head of department. Never throws. */
export async function recordAttention(service: SupabaseClient, item: NewAttention): Promise<string | null> {
  try {
    // A plain insert: the one-per-action index is partial (client_ref not null), which an upsert can't target.
    const { data, error } = await table(service)
      .insert(
        {
          tenant_id: item.tenantId,
          kind: item.kind,
          department: item.department,
          reason: item.reason,
          message: item.message,
          record_type: item.recordType ?? null,
          record_ref: item.recordRef ?? null,
          client_ref: item.clientRef ?? null,
          endpoint: item.endpoint ?? null,
          detail: item.detail ?? {},
          created_by: item.createdBy,
          created_by_name: item.createdByName,
          device_id: item.deviceId ?? null,
          offline_at: item.offlineAt ?? null,
        },
      )
      .select("id");
    if (error) {
      // 23505: already filed by an earlier send of the same action, so no second alert.
      if (error.code !== "23505" && !MISSING_TABLE(error)) console.warn("[recordAttention]", error.code, error.message);
      return null;
    }
    const id = (data?.[0]?.id as string | undefined) ?? null;
    // Already filed by an earlier send of the same action: no second alert.
    if (!id) return null;
    const area = ATTENTION_AREA_LABEL[attentionAreaForKind(item.kind)];
    await sendAlert({
      tenantId: item.tenantId,
      type: attentionAlertType(item.kind),
      title: item.reason === "needs_attention" ? `${area}: an offline change needs a look` : `${area}: an offline change wasn't saved`,
      body: `${item.createdByName ?? "Someone"}: ${item.message}`,
      severity: item.reason === "needs_attention" ? "info" : "warning",
      entityType: "attention_item",
      entityId: id,
      // The person who made it, plus their head of department.
      assigneeUserId: item.createdBy,
    });
    return id;
  } catch (e) {
    console.warn("[recordAttention]", e);
    return null;
  }
}

export type AttentionList = { items: AttentionItem[]; open: number; ready: boolean };

/** The items this person may see: open ones first (oldest first), then the last week's closed ones. */
export async function listAttention(service: SupabaseClient, tenantId: string, viewer: AttentionViewer, opts: { closedDays?: number } = {}): Promise<AttentionList> {
  const filter = attentionVisibilityFilter(viewer);
  const since = new Date(Date.now() - (opts.closedDays ?? 7) * 86_400_000).toISOString();
  let open = table(service).select("*").eq("tenant_id", tenantId).eq("status", "open").order("created_at").limit(200);
  let closed = table(service).select("*").eq("tenant_id", tenantId).neq("status", "open").gte("created_at", since).order("resolved_at", { ascending: false }).limit(50);
  if (filter) {
    open = open.or(filter);
    closed = closed.or(filter);
  }
  const [o, c] = await Promise.all([open, closed]);
  if (o.error) return { items: [], open: 0, ready: !MISSING_TABLE(o.error) };
  const items = [...((o.data ?? []) as AttentionItem[]), ...((c.data ?? []) as AttentionItem[])].filter((i) => canSeeAttention(viewer, i));
  return { items, open: items.filter((i) => i.status === "open").length, ready: true };
}

/** Only the number of open items this person sees (the header chip). */
export async function countAttention(service: SupabaseClient, tenantId: string, viewer: AttentionViewer): Promise<number> {
  const filter = attentionVisibilityFilter(viewer);
  let q = table(service).select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "open");
  if (filter) q = q.or(filter);
  const { count, error } = await q;
  return error ? 0 : (count ?? 0);
}

export async function getAttention(service: SupabaseClient, tenantId: string, id: string): Promise<AttentionItem | null> {
  const { data, error } = await table(service).select("*").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  return error ? null : ((data as AttentionItem | null) ?? null);
}

/**
 * The open item a resend is approving, if this person may approve it: a too-old action (managers), or a
 * settings clash held with both versions (managers, or the head of the department it belongs to; OF-9).
 */
export async function openApprovalItem(
  service: SupabaseClient,
  tenantId: string,
  id: string,
  clientRef: string,
  who: { manager: boolean; hodOf: string | null },
): Promise<AttentionItem | null> {
  const item = await getAttention(service, tenantId, id);
  if (!item || item.status !== "open" || item.client_ref !== clientRef) return null;
  return canApproveAttention(who, item) ? item : null;
}

/** Closes an item and writes the audit line. Returns false when it was already closed. */
export async function closeAttention(
  service: SupabaseClient,
  tenantId: string,
  item: AttentionItem,
  close: { status: Exclude<AttentionStatus, "open">; resolution: string; by: { userId: string; name: string | null } },
): Promise<boolean> {
  const at = new Date().toISOString();
  const { data, error } = await table(service)
    .update({ status: close.status, resolution: close.resolution, resolved_by: close.by.userId, resolved_by_name: close.by.name, resolved_at: at })
    .eq("tenant_id", tenantId)
    .eq("id", item.id)
    .eq("status", "open")
    .select("id");
  if (error || !data?.length) return false;
  await recordAudit(service, {
    tenantId,
    action: "attention_item_resolved",
    entityType: "attention_item",
    entityId: item.id,
    before: { status: "open", reason: item.reason, kind: item.kind, message: item.message, client_ref: item.client_ref, created_by_name: item.created_by_name },
    after: { status: close.status, resolution: close.resolution, resolved_at: at },
  });
  return true;
}

/**
 * Items open past 24 hours are passed to the managers once (plan section 7): marked, and an alert that only
 * owners and general managers' alert groups take ("other"). Run hourly by the alerts cron.
 */
export async function sweepAttentionEscalations(service: SupabaseClient, tenantId: string, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ATTENTION_ESCALATE_HOURS * 3_600_000).toISOString();
  const { data, error } = await table(service)
    .select("id, kind, message, created_by_name")
    .eq("tenant_id", tenantId)
    .eq("status", "open")
    .is("escalated_at", null)
    .lte("created_at", cutoff)
    .limit(100);
  if (error || !data?.length) return 0;
  let n = 0;
  for (const row of data as { id: string; kind: string; message: string; created_by_name: string | null }[]) {
    const { data: marked } = await table(service).update({ escalated_at: now.toISOString() }).eq("id", row.id).is("escalated_at", null).select("id");
    if (!marked?.length) continue;
    n += 1;
    await sendAlert({
      tenantId,
      type: ATTENTION_ESCALATED_ALERT,
      title: `Open over ${ATTENTION_ESCALATE_HOURS} hours: ${ATTENTION_AREA_LABEL[attentionAreaForKind(row.kind)]}`,
      body: `${row.created_by_name ?? "Someone"}: ${row.message}`,
      severity: "warning",
      entityType: "attention_item",
      entityId: row.id,
      dedupeHours: 24 * 30,
    });
  }
  return n;
}

/** Open items for the night audit list. Empty (not an error) without the table. */
export async function openAttentionForAudit(service: SupabaseClient, tenantId: string, before: string) {
  const { data, error } = await table(service)
    .select("kind, message, created_by_name, created_at")
    .eq("tenant_id", tenantId)
    .eq("status", "open")
    .lt("created_at", before)
    .order("created_at")
    .limit(200);
  if (error) return [];
  return (data ?? []) as { kind: string; message: string; created_by_name: string | null; created_at: string }[];
}
