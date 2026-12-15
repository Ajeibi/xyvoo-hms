import { createHash, randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { attributionOf, replaceActor, setOfflineApproval } from "@/lib/hms/attribution";
import { actingAsSchema, checkActingAs, checkOfflineApproval, offlinePinSchema } from "@/lib/hms/offline-pins";
import { getSessionUser } from "@/lib/supabase/auth-server";
import { closeAttention, openApprovalItem, recordAttention } from "@/lib/hms/attention";
import { isAttentionManager, pathFitsEndpoint, type AttentionReason } from "@/lib/hms/attention-rules";
import { CLOCK_TOLERANCE_MS, DEFAULT_MAX_ACTION_AGE_HOURS } from "@/lib/hms/pwa/offline/constants";

/*
 * The server contract for every HMS write the app sends (offline plan section 5). A route wraps its work in
 * runOfflineAction and gets, in one place:
 *   1. idempotency on `clientRef`: the first answer is kept in hotel.client_requests, and a second send of
 *      the same ref gets that answer back with duplicate:true and nothing is done again
 *   2. `offlineAt` (when it was really made, device time corrected by the last known server offset),
 *      `deviceId` and `baseVersion` (the record's version the device saw), handed to the handler
 *   5. a refusal or flag when the action is older than its age limit
 *   6. the audit line `offline_action_synced` with device, user, both times, clock skew and outcome
 * The route writes only its own clash rule (plan section 6) and answers with one of five outcomes:
 *   ok · duplicate · adjusted (accepted with a change) · needs_attention (saved but flagged) · refused
 * A business rule is never a bare 500.
 *
 * Without the migration (20270110100000_hms_client_requests.sql) duplicates are still caught through the
 * audit line, as before.
 */

export const CLIENT_REF = /^[A-Za-z0-9-]{8,64}$/;

/** The fields hmsMutate and the outbox add to every write. All optional: a plain online call works too. */
export const offlineMetaSchema = z.object({
  clientRef: z.string().regex(CLIENT_REF, "Bad action reference.").optional(),
  /** When the action was made, in server time as the device knew it (ISO). */
  offlineAt: z.string().max(40).optional(),
  clockSkewMs: z.number().finite().optional(),
  deviceId: z.string().max(64).optional().nullable(),
  /** The record's updated_at (or version) the device saw when the person acted. */
  baseVersion: z.string().max(64).optional().nullable(),
  /** The real path the action was sent to, so a change that lands in "Needs attention" can be sent again. */
  sentTo: z.string().max(300).optional(),
  /** A manager approving an action refused for its age: the "Needs attention" item that holds it. */
  approvalId: z.string().uuid().optional(),
  /** A PIN approval checked on the device while offline, in place of the PIN (OF-8). */
  offlinePin: offlinePinSchema.optional(),
  /** Someone took the keys on this shared screen while offline (OF-8). */
  actingAs: actingAsSchema.optional(),
});
export type OfflineMeta = z.infer<typeof offlineMetaSchema>;

export type OfflineOutcomeName = "ok" | "duplicate" | "adjusted" | "needs_attention" | "refused";

/** A stable uuid for this hotel's action ref, to use as the new row's id (two racing sends can't both insert). */
export function entityIdFor(tenantId: string, clientRef: string): string {
  const h = createHash("sha256").update(`${tenantId}:${clientRef}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50; // version 5 layout
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

export type OfflineContext = {
  /** Use as the new row's id when the action creates one. */
  entityId: string;
  /** When it was made (server time as the device knew it); null for a direct online call. */
  offlineAt: Date | null;
  /** True when it was made noticeably (over a minute) before it arrived: it waited on the device. */
  tookOffline: boolean;
  /** The record version the device saw, or null. */
  baseVersion: string | null;
  deviceId: string | null;
  /** The device clock was off by more than the tolerance when the action was made. */
  clockOff: boolean;
};

type Saved = { entityType: string; entityId: string; result?: Record<string, unknown> };

export type OfflineOutcome =
  | ({ ok: true } & Saved)
  /** Accepted, but not exactly as asked (a later status ignored, a new room). `adjusted` is the plain message. */
  | ({ adjusted: string } & Saved)
  /** Saved, and flagged for a person to look at. `needsAttention` is the plain message. */
  | ({ needsAttention: string } & Saved)
  /** The record had already been made by an earlier send (primary key hit). */
  | { duplicate: true; result?: Record<string, unknown> }
  /**
   * Not saved, with a plain reason. 422 unless given; 409 for "someone changed it first".
   * `current`: the record as it is now, shown next to the offline change in Needs attention (OF-9).
   * `pick`: the department's head may choose the offline change over the current one there.
   * `extra`: more for the screen, sent with the refusal (a payment waiting for accounting sends its status).
   */
  | {
      refused: string;
      code?: string;
      status?: number;
      current?: Record<string, unknown>;
      pick?: boolean;
      record?: { type?: string | null; ref?: string | null };
      extra?: Record<string, unknown>;
    };

export type OfflineResponse = { status: number; body: Record<string, unknown> };

/** Reads when the action was made. Invalid, or in the future by more than clock drift, means "now". */
export function acceptedOfflineAt(offlineAt: string | undefined, now = new Date()): Date | null {
  if (!offlineAt) return null;
  const at = new Date(offlineAt);
  if (Number.isNaN(at.getTime())) return null;
  return at.getTime() - now.getTime() > 2 * 60_000 ? now : at;
}

export function tooOldMessage(maxAgeHours: number) {
  return `This was saved more than ${maxAgeHours} hours ago, so it can't be sent now. It is waiting in Needs attention, where a manager can approve it or you can discard it.`;
}

/** Kept this long for duplicate checks (days). */
export const CLIENT_REQUEST_KEEP_DAYS = 7;
/** A "working" claim older than this was left by a crash: the next send takes it over (ms). */
const STALE_CLAIM_MS = 2 * 60_000;

const MISSING_TABLE = (e: { code?: string; message?: string } | null) =>
  Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || /client_requests/.test(e.message ?? "")));

type Claim =
  | { kind: "new" }
  | { kind: "done"; status: number; body: Record<string, unknown> }
  | { kind: "working" }
  /** The table isn't there yet (migration not run): fall back to the audit line. */
  | { kind: "no-table" };

const requests = (service: SupabaseClient) => service.schema("hotel").from("client_requests");

async function claim(
  service: SupabaseClient,
  row: { tenant_id: string; client_ref: string; endpoint: string; kind: string; user_id: string | null; device_id: string | null; offline_at: string | null },
  now: Date,
): Promise<Claim> {
  const { data: inserted, error } = await requests(service)
    .upsert({ ...row, state: "working", created_at: now.toISOString() }, { onConflict: "tenant_id,client_ref", ignoreDuplicates: true })
    .select("client_ref");
  if (error) return MISSING_TABLE(error) ? { kind: "no-table" } : { kind: "new" };
  if (inserted && inserted.length > 0) return { kind: "new" };

  const { data: prior, error: readError } = await requests(service)
    .select("state, http_status, result, created_at")
    .eq("tenant_id", row.tenant_id)
    .eq("client_ref", row.client_ref)
    .maybeSingle();
  if (readError) return MISSING_TABLE(readError) ? { kind: "no-table" } : { kind: "working" };
  if (!prior) return { kind: "new" };
  const p = prior as { state: string; http_status: number | null; result: Record<string, unknown> | null; created_at: string };
  if (p.state === "done") return { kind: "done", status: p.http_status ?? 200, body: p.result ?? { ok: true } };
  // Left "working" by a send that never finished: take it over.
  if (now.getTime() - new Date(p.created_at).getTime() > STALE_CLAIM_MS) {
    const { data: taken } = await requests(service)
      .update({ created_at: now.toISOString() })
      .eq("tenant_id", row.tenant_id)
      .eq("client_ref", row.client_ref)
      .eq("state", "working")
      .eq("created_at", p.created_at)
      .select("client_ref");
    if (taken && taken.length > 0) return { kind: "new" };
  }
  return { kind: "working" };
}

async function auditPrior(service: SupabaseClient, tenantId: string, clientRef: string) {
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

async function finish(service: SupabaseClient, tenantId: string, clientRef: string, outcome: OfflineOutcomeName, status: number, body: Record<string, unknown>) {
  await requests(service)
    .update({ state: "done", outcome: outcome === "duplicate" ? "ok" : outcome, http_status: status, result: body })
    .eq("tenant_id", tenantId)
    .eq("client_ref", clientRef);
  // Now and then, trim rows past the keep period (cheap, indexed).
  if (Math.random() < 0.02) {
    const cutoff = new Date(Date.now() - CLIENT_REQUEST_KEEP_DAYS * 86_400_000).toISOString();
    await requests(service).delete().lt("created_at", cutoff);
  }
}

async function release(service: SupabaseClient, tenantId: string, clientRef: string) {
  await requests(service).delete().eq("tenant_id", tenantId).eq("client_ref", clientRef).eq("state", "working");
}

export async function runOfflineAction(args: {
  service: SupabaseClient;
  tenantId: string;
  /** The signed-in person, for the request record. The audit line finds them through `service`. */
  userId?: string | null;
  /** Action type, e.g. "hk-task-advance". Goes in the audit line. */
  kind: string;
  /** Route path, for the request record (e.g. "/api/hotel/housekeeping/tasks/[id]"). */
  endpoint?: string;
  meta: OfflineMeta;
  /** Older than this (hours) is refused. Default 72 (plan decision 7). */
  maxAgeHours?: number;
  now?: Date;
  /** How the route is called, so Needs attention sends a held change back the same way. Default POST. */
  method?: "POST" | "PATCH" | "PUT" | "DELETE";
  handler: (ctx: OfflineContext) => Promise<OfflineOutcome>;
}): Promise<OfflineResponse> {
  const now = args.now ?? new Date();
  const maxAgeHours = args.maxAgeHours ?? DEFAULT_MAX_ACTION_AGE_HOURS;
  const { clientRef } = args.meta;
  const deviceId = args.meta.deviceId ?? null;
  const offlineAt = acceptedOfflineAt(args.meta.offlineAt, now);

  let tableReady = false;
  // A manager approved sending an item from "Needs attention" again, but the server already has it (the first send
  // got through after all): the item is settled, so it closes instead of staying open with nothing left to do.
  const closeApprovedDuplicate = async () => {
    const who = attributionOf(args.service)?.actor ?? null;
    if (!clientRef || !args.meta.approvalId || !who) return;
    const item = await openApprovalItem(args.service, args.tenantId, args.meta.approvalId, clientRef, {
      manager: isAttentionManager({ role: who.role, departmentRole: who.department }),
      hodOf: who.staffLevel === "hod" ? who.department : null,
    });
    if (!item) return;
    await closeAttention(args.service, args.tenantId, item, {
      status: "resolved",
      resolution: "Already saved: the first send got through, so nothing was sent again.",
      by: { userId: who.userId, name: who.name },
    });
  };

  if (clientRef) {
    const c = await claim(
      args.service,
      {
        tenant_id: args.tenantId,
        client_ref: clientRef,
        endpoint: args.endpoint ?? args.kind,
        kind: args.kind,
        user_id: args.userId ?? null,
        device_id: deviceId,
        offline_at: offlineAt ? offlineAt.toISOString() : null,
      },
      now,
    );
    if (c.kind === "done") {
      await closeApprovedDuplicate();
      return { status: c.status, body: { ...c.body, duplicate: true, outcome: "duplicate", firstOutcome: c.body.outcome ?? "ok" } };
    }
    if (c.kind === "working") {
      return { status: 429, body: { ok: false, error: "This is already being saved. It will be checked again in a moment.", code: "in_progress" } };
    }
    if (c.kind === "no-table") {
      const prior = await auditPrior(args.service, args.tenantId, clientRef);
      if (prior) await closeApprovedDuplicate();
      if (prior) return { status: 200, body: { ok: true, duplicate: true, outcome: "duplicate", id: prior.entity_id } };
    } else tableReady = true;
  }

  const done = async (outcome: OfflineOutcomeName, status: number, body: Record<string, unknown>): Promise<OfflineResponse> => {
    if (clientRef && tableReady) await finish(args.service, args.tenantId, clientRef, outcome, status, body);
    return { status, body };
  };
  const refuse = async (message: string, code: string | undefined, status: number, extra?: Record<string, unknown>): Promise<OfflineResponse> => {
    if (clientRef && tableReady) await release(args.service, args.tenantId, clientRef);
    return { status, body: { ...extra, ok: false, outcome: "refused", error: message, ...(code ? { code } : {}) } };
  };

  // "Needs attention" (plan section 7): who made it, and a way to file what the server flagged or refused.
  const actor = attributionOf(args.service)?.actor ?? null;
  const fileAttention = async (
    reason: AttentionReason,
    message: string,
    record?: { type?: string | null; ref?: string | null },
    status?: number,
    extra?: { current?: Record<string, unknown>; pick?: boolean },
  ) => {
    const { approvalId: _a, ...payload } = args.meta as OfflineMeta & Record<string, unknown>;
    const sentTo = args.meta.sentTo && args.endpoint && pathFitsEndpoint(args.endpoint, args.meta.sentTo) ? args.meta.sentTo : null;
    await recordAttention(args.service, {
      tenantId: args.tenantId,
      kind: args.kind,
      reason,
      message,
      department: actor?.department ?? null,
      recordType: record?.type ?? null,
      recordRef: record?.ref ?? null,
      clientRef: clientRef ?? null,
      endpoint: sentTo,
      detail: {
        payload,
        offlineAt: offlineAt?.toISOString() ?? null,
        serverAt: now.toISOString(),
        clockSkewMs: args.meta.clockSkewMs ?? 0,
        ...(status ? { status } : {}),
        ...(args.method && args.method !== "POST" ? { method: args.method } : {}),
        ...(extra?.current ? { current: extra.current } : {}),
        ...(extra?.pick ? { pick: true } : {}),
      },
      createdBy: actor?.userId ?? args.userId ?? null,
      createdByName: actor?.name ?? null,
      deviceId,
      offlineAt: offlineAt?.toISOString() ?? null,
    });
  };

  // A manager approving an action held for its age sends it again with the item's id: the age limit is lifted once.
  // OF-9: a settings clash held with both versions comes back the same way when the department's head (or a
  // manager) picks the offline change; then it is saved over the current one, without the "changed since" check.
  const approval =
    clientRef && args.meta.approvalId && actor
      ? await openApprovalItem(args.service, args.tenantId, args.meta.approvalId, clientRef, {
          manager: isAttentionManager({ role: actor.role, departmentRole: actor.department }),
          hodOf: actor.staffLevel === "hod" ? actor.department : null,
        })
      : null;
  const picked = Boolean(approval && approval.reason === "conflict");

  if (!approval && offlineAt && now.getTime() - offlineAt.getTime() > maxAgeHours * 3_600_000) {
    if (clientRef) await fileAttention("too_old", tooOldMessage(maxAgeHours));
    return refuse(tooOldMessage(maxAgeHours), "too_old", 400);
  }

  const skew = args.meta.clockSkewMs ?? 0;
  const ctx: OfflineContext = {
    entityId: clientRef ? entityIdFor(args.tenantId, clientRef) : randomUUID(),
    offlineAt,
    tookOffline: Boolean(offlineAt && now.getTime() - offlineAt.getTime() > 60_000),
    baseVersion: picked ? null : (args.meta.baseVersion ?? null),
    deviceId,
    clockOff: Math.abs(skew) > CLOCK_TOLERANCE_MS,
  };

  // OF-8: who took the keys offline, and any PIN approval checked on the device, are re-checked now.
  // Both proofs are tied to the clientRef, so neither means anything without one.
  const pinFlags: string[] = [];
  if (args.meta.actingAs && clientRef) {
    const session = await getSessionUser().catch(() => null);
    const acting = session
      ? await checkActingAs(args.service, args.tenantId, session.id, args.meta.actingAs, clientRef)
      : { actor: null, flag: "Made offline by someone who took the keys, but the screen's login couldn't be checked." };
    if (acting.actor) replaceActor(args.service, acting.actor);
    if (acting.flag) pinFlags.push(acting.flag);
  }
  if (args.meta.offlinePin && clientRef) {
    const check = await checkOfflineApproval(args.service, args.tenantId, args.meta.offlinePin, attributionOf(args.service)?.actor ?? null, clientRef);
    if (!check.ok) {
      await fileAttention("needs_attention", check.message);
      return refuse(check.message, "offline_pin", 403);
    }
    setOfflineApproval(args.service, { approver: check.approver });
    if (check.flag) pinFlags.push(check.flag);
  }

  let outcome: OfflineOutcome;
  try {
    outcome = await args.handler(ctx);
    // Saved, but the PIN behind it changed (or its person can't approve) since: a person has to look.
    if (pinFlags.length && ("ok" in outcome || "adjusted" in outcome)) {
      const { entityType, entityId, result } = outcome;
      const before = "adjusted" in outcome ? `${outcome.adjusted} ` : "";
      outcome = { needsAttention: `${before}${pinFlags.join(" ")}`, entityType, entityId, result };
    }
  } catch (e) {
    if (clientRef && tableReady) await release(args.service, args.tenantId, clientRef);
    throw e;
  }

  if ("refused" in outcome) {
    // Someone changed the record while this waited on a device: the person needs to see it wasn't saved.
    if (clientRef && ctx.tookOffline && !approval && (outcome.status === 409 || outcome.code === "conflict")) {
      await fileAttention("conflict", outcome.refused, outcome.record, outcome.status ?? 409, { current: outcome.current, pick: outcome.pick });
    }
    return refuse(outcome.refused, outcome.code, outcome.status ?? 422, outcome.extra);
  }
  if ("duplicate" in outcome) {
    if (approval && actor) {
      await closeAttention(args.service, args.tenantId, approval, {
        status: "resolved",
        resolution: "Already saved: the first send got through, so nothing was sent again.",
        by: { userId: actor.userId, name: actor.name },
      });
    }
    return done("duplicate", 200, { ok: true, duplicate: true, outcome: "duplicate", ...outcome.result });
  }

  const name: OfflineOutcomeName = "adjusted" in outcome ? "adjusted" : "needsAttention" in outcome ? "needs_attention" : "ok";
  const message = "adjusted" in outcome ? outcome.adjusted : "needsAttention" in outcome ? outcome.needsAttention : null;

  // A line for every action that waited on a device, every flagged one, and (without the table) every
  // referenced one, since then the audit line is what catches a second send.
  if (clientRef && (ctx.tookOffline || name !== "ok" || !tableReady || args.meta.offlinePin || args.meta.actingAs)) {
    await recordAudit(args.service, {
      tenantId: args.tenantId,
      action: "offline_action_synced",
      entityType: outcome.entityType,
      entityId: outcome.entityId,
      device: deviceId,
      after: {
        clientRef,
        kind: args.kind,
        outcome: name,
        message,
        deviceId,
        userId: args.userId ?? null,
        offlineAt: offlineAt ? offlineAt.toISOString() : null,
        serverAt: now.toISOString(),
        clockSkewMs: skew,
        clockOff: ctx.clockOff,
        ...(args.meta.offlinePin ? { offlinePin: { approverId: args.meta.offlinePin.userId, at: args.meta.offlinePin.at ?? null } } : {}),
        ...(args.meta.actingAs ? { actingAs: args.meta.actingAs.userId } : {}),
      },
    });
  }

  // Saved with a flag, or changed by someone else while it waited: into "Needs attention".
  if (clientRef && message && (name === "needs_attention" || ctx.tookOffline)) {
    await fileAttention(name === "needs_attention" ? "needs_attention" : "conflict", message, { type: outcome.entityType, ref: outcome.entityId });
  }
  if (approval && actor) {
    await closeAttention(args.service, args.tenantId, approval, {
      status: "approved",
      resolution: picked ? "The offline change was chosen over the current one and saved." : "Approved by a manager and sent again.",
      by: { userId: actor.userId, name: actor.name },
    });
  }

  const body: Record<string, unknown> = {
    ok: true,
    outcome: name,
    id: outcome.entityId,
    ...(message ? { message } : {}),
    ...(ctx.clockOff ? { clockOff: true } : {}),
    ...outcome.result,
  };
  return done(name, 200, body);
}
