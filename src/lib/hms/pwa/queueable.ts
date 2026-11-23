import { createHash, randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { DEFAULT_MAX_ACTION_AGE_HOURS } from "@/lib/hms/pwa/offline/constants";

/*
 * The server contract for endpoints that accept actions queued on a device (plan 6.4). An endpoint that
 * wants to be queueable wraps its work in runQueueableAction and gets, in one place:
 *   - a clientRef per action, and idempotency: a second send of the same ref returns duplicate:true and
 *     writes nothing more
 *   - a refusal, with a plain message, when the action is older than its limit
 *   - the time the action was really made (offlineAt) handed to the handler, next to the server's own time
 *   - an audit line `offline_action_synced` naming the ref, the action, both times and the clock skew
 * Never queue money, room assignment or anything needing a PIN (plan 8.1): those endpoints must not use this.
 *
 * Idempotency has two layers. The audit line is checked first (works for any endpoint, no migration).
 * Endpoints that insert a row should also give it id = entityIdFor(tenant, clientRef), so even two
 * sends that race each other can't both insert (the second hits the primary key and reports duplicate).
 */

export const CLIENT_REF = /^[A-Za-z0-9-]{8,64}$/;

/** The fields the app's sync engine adds to every queued body. */
export const queueableMetaSchema = z.object({
  clientRef: z.string().regex(CLIENT_REF, "Bad action reference.").optional(),
  /** When the action was made, in server time as the device knew it (ISO). */
  offlineAt: z.string().max(40).optional(),
  clockSkewMs: z.number().finite().optional(),
});
export type QueueableMeta = z.infer<typeof queueableMetaSchema>;

/** A stable uuid for this hotel's action ref, to use as the new row's id. */
export function entityIdFor(tenantId: string, clientRef: string): string {
  const h = createHash("sha256").update(`${tenantId}:${clientRef}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50; // version 5 layout
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

export type QueueableContext = {
  /** Use as the new row's id when the action creates one. */
  entityId: string;
  /** When it was made (server time as the device knew it); null for a direct online call. */
  offlineAt: Date | null;
  /** True when it was made noticeably before it arrived. */
  tookOffline: boolean;
};

export type QueueableOutcome =
  | { ok: true; entityType: string; entityId: string; result?: Record<string, unknown> }
  /** The record had already been created by an earlier send (primary key hit). */
  | { duplicate: true; result?: Record<string, unknown> }
  /** The server's record has moved on: sent back as "needs review", nothing applied. */
  | { conflict: string }
  | { error: string; status?: number };

export type QueueableResponse = { status: number; body: Record<string, unknown> };

/** Reads when the action was made. Invalid, or in the future by more than clock drift, means "now". */
export function acceptedOfflineAt(offlineAt: string | undefined, now = new Date()): Date | null {
  if (!offlineAt) return null;
  const at = new Date(offlineAt);
  if (Number.isNaN(at.getTime())) return null;
  return at.getTime() - now.getTime() > 2 * 60_000 ? now : at;
}

export function tooOldMessage(maxAgeHours: number) {
  return `This was saved more than ${maxAgeHours} hours ago, so it can't be sent now. Check it is still needed, then do it again.`;
}

async function alreadySynced(service: SupabaseClient, tenantId: string, clientRef: string) {
  const { data } = await service
    .schema("hotel")
    .from("audit_logs")
    .select("id, entity_id")
    .eq("tenant_id", tenantId)
    .eq("action", "offline_action_synced")
    .eq("after_state->>clientRef", clientRef)
    .limit(1)
    .maybeSingle();
  return data as { id: string; entity_id: string | null } | null;
}

export async function runQueueableAction(args: {
  service: SupabaseClient;
  tenantId: string;
  /** Action type, e.g. "shift-note". Goes in the audit line. */
  kind: string;
  meta: QueueableMeta;
  maxAgeHours?: number;
  now?: Date;
  handler: (ctx: QueueableContext) => Promise<QueueableOutcome>;
}): Promise<QueueableResponse> {
  const now = args.now ?? new Date();
  const maxAgeHours = args.maxAgeHours ?? DEFAULT_MAX_ACTION_AGE_HOURS;
  const { clientRef } = args.meta;

  if (clientRef) {
    const prior = await alreadySynced(args.service, args.tenantId, clientRef);
    if (prior) return { status: 200, body: { ok: true, duplicate: true, id: prior.entity_id } };
  }

  const offlineAt = acceptedOfflineAt(args.meta.offlineAt, now);
  if (offlineAt && now.getTime() - offlineAt.getTime() > maxAgeHours * 3_600_000) {
    return { status: 400, body: { error: tooOldMessage(maxAgeHours), code: "too_old" } };
  }

  const entityId = clientRef ? entityIdFor(args.tenantId, clientRef) : randomUUID();
  const ctx: QueueableContext = { entityId, offlineAt, tookOffline: Boolean(offlineAt && now.getTime() - offlineAt.getTime() > 60_000) };
  const outcome = await args.handler(ctx);

  if ("duplicate" in outcome) return { status: 200, body: { ok: true, duplicate: true, ...outcome.result } };
  if ("conflict" in outcome) return { status: 409, body: { error: outcome.conflict, code: "conflict" } };
  if ("error" in outcome) return { status: outcome.status ?? 400, body: { error: outcome.error } };

  // Only actions that came from a queue (they carry a ref) are logged as synced.
  if (clientRef) {
    await recordAudit(args.service, {
      tenantId: args.tenantId,
      action: "offline_action_synced",
      entityType: outcome.entityType,
      entityId: outcome.entityId,
      after: {
        clientRef,
        kind: args.kind,
        offlineAt: offlineAt ? offlineAt.toISOString() : null,
        serverAt: now.toISOString(),
        clockSkewMs: args.meta.clockSkewMs ?? 0,
      },
    });
  }
  return { status: 200, body: { ok: true, id: outcome.entityId, ...outcome.result } };
}
