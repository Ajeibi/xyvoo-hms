import type { SupabaseClient } from "@supabase/supabase-js";
import {
  acceptedOfflineAt,
  CLIENT_REF,
  entityIdFor,
  offlineMetaSchema,
  runOfflineAction,
  tooOldMessage,
  type OfflineMeta,
  type OfflineResponse,
} from "@/lib/hms/offline-contract";

/*
 * The first version of the server contract for queued actions (PWA plan 6.4), now a thin layer over
 * `src/lib/hms/offline-contract.ts` so every endpoint already using it gets the shared duplicate table.
 * Routes moving onto the offline-first plan call runOfflineAction directly, with its five outcomes.
 * Here, a `conflict` is sent back as a refusal with code "conflict" (409), as before.
 */

export { acceptedOfflineAt, CLIENT_REF, entityIdFor, tooOldMessage };

/** Age limit for routes still on this layer (hours). New routes default to 72 (plan decision 7). */
export const LEGACY_MAX_ACTION_AGE_HOURS = 12;

export const queueableMetaSchema = offlineMetaSchema;
export type QueueableMeta = OfflineMeta;

export type QueueableContext = {
  entityId: string;
  offlineAt: Date | null;
  tookOffline: boolean;
};

export type QueueableOutcome =
  | { ok: true; entityType: string; entityId: string; result?: Record<string, unknown> }
  | { duplicate: true; result?: Record<string, unknown> }
  | { conflict: string }
  | { error: string; status?: number };

export type QueueableResponse = OfflineResponse;

export async function runQueueableAction(args: {
  service: SupabaseClient;
  tenantId: string;
  kind: string;
  meta: QueueableMeta;
  maxAgeHours?: number;
  now?: Date;
  handler: (ctx: QueueableContext) => Promise<QueueableOutcome>;
}): Promise<QueueableResponse> {
  return runOfflineAction({
    service: args.service,
    tenantId: args.tenantId,
    kind: args.kind,
    meta: args.meta,
    maxAgeHours: args.maxAgeHours ?? LEGACY_MAX_ACTION_AGE_HOURS,
    now: args.now,
    handler: async (ctx) => {
      const out = await args.handler(ctx);
      if ("conflict" in out) return { refused: out.conflict, code: "conflict", status: 409 };
      if ("error" in out) return { refused: out.error, status: out.status ?? 400 };
      return out;
    },
  });
}
