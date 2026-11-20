import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { recordAudit } from "@/lib/hms/audit";
import { getHmsApp } from "@/lib/hms/pwa/apps";

/** Install links last a week unless the admin picks otherwise (plan decision 4). */
export const DEFAULT_LINK_DAYS = 7;
export const MAX_LINK_DAYS = 30;

export type InstallLinkRow = {
  id: string;
  app_id: string;
  label: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_by_name: string | null;
  created_at: string;
  last_opened_at: string | null;
  open_count: number;
};

export type InstallLinkStatus = "active" | "expired" | "revoked";

export function linkStatus(row: Pick<InstallLinkRow, "expires_at" | "revoked_at">, now = Date.now()): InstallLinkStatus {
  if (row.revoked_at) return "revoked";
  return new Date(row.expires_at).getTime() <= now ? "expired" : "active";
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

const COLUMNS = "id, app_id, label, expires_at, revoked_at, created_by_name, created_at, last_opened_at, open_count";

/** Creates a link and returns the token once; only its hash is kept. */
export async function createInstallLink(
  service: SupabaseClient,
  input: { tenantId: string; appId: string; days?: number; label?: string | null; userId: string; userName: string | null },
) {
  if (!getHmsApp(input.appId)) return { ok: false as const, error: "Unknown app." };
  const days = Math.min(Math.max(Math.round(input.days ?? DEFAULT_LINK_DAYS), 1), MAX_LINK_DAYS);
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  const { data, error } = await service
    .schema("hotel")
    .from("app_install_links")
    .insert({
      tenant_id: input.tenantId,
      app_id: input.appId,
      token_hash: hashToken(token),
      label: input.label?.trim().slice(0, 80) || null,
      expires_at: expiresAt,
      created_by: input.userId,
      created_by_name: input.userName,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) {
    console.error("[install-links create]", error?.message);
    return { ok: false as const, error: "Could not create the link. Has the app install migration been run?" };
  }
  await recordAudit(service, {
    tenantId: input.tenantId,
    action: "app_install_link_created",
    entityType: "app_install_link",
    entityId: data.id,
    after: { app: input.appId, expiresAt, label: input.label?.trim() || null },
  });
  return { ok: true as const, token, link: data as InstallLinkRow };
}

export async function listInstallLinks(service: SupabaseClient, tenantId: string) {
  const { data, error } = await service
    .schema("hotel")
    .from("app_install_links")
    .select(COLUMNS)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    console.warn("[install-links list]", error.message);
    return { rows: [] as InstallLinkRow[], missing: true };
  }
  return { rows: (data ?? []) as InstallLinkRow[], missing: false };
}

export async function revokeInstallLink(service: SupabaseClient, tenantId: string, id: string, userId: string) {
  const { data, error } = await service
    .schema("hotel")
    .from("app_install_links")
    .update({ revoked_at: new Date().toISOString(), revoked_by: userId })
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .is("revoked_at", null)
    .select("id, app_id")
    .maybeSingle();
  if (error || !data) return { ok: false as const, error: error ? "Could not revoke the link." : "That link is already revoked or does not exist." };
  await recordAudit(service, {
    tenantId,
    action: "app_install_link_revoked",
    entityType: "app_install_link",
    entityId: id,
    after: { app: data.app_id },
  });
  return { ok: true as const };
}

/** Checks a token for one hotel and app, without a session. Counts the open when valid. */
export async function checkInstallToken(tenantId: string, appId: string, token: string | null | undefined) {
  if (!token || token.length < 16 || token.length > 128) return { valid: false as const, reason: "missing" as const };
  const service = createServerSupabaseClient();
  const { data } = await service
    .schema("hotel")
    .from("app_install_links")
    .select("id, expires_at, revoked_at, open_count, app_id, tenant_id")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (!data || data.tenant_id !== tenantId || data.app_id !== appId) return { valid: false as const, reason: "invalid" as const };
  const status = linkStatus(data);
  if (status !== "active") return { valid: false as const, reason: status };
  void service
    .schema("hotel")
    .from("app_install_links")
    .update({ last_opened_at: new Date().toISOString(), open_count: (data.open_count ?? 0) + 1 })
    .eq("id", data.id)
    .then(() => {});
  return { valid: true as const, linkId: data.id as string };
}
