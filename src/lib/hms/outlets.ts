import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { addDaysToDate, postingDate } from "@/lib/hms/business-date";
import { outletHasProducts } from "@/lib/hms/outlet-products";
import { deleteFbOutlet, fbOutletHasOrders, linkFbOutlet, syncFbOutlet } from "@/lib/hms/outlet-fb-link";
import {
  outletKey,
  type OutletBooksMode,
  type OutletBuyingMode,
  type OutletInfo,
  type OutletStatus,
  type OutletTemplate,
} from "@/lib/hms/outlet-keys";

/*
 * Loads and saves a hotel's points of sale (hotel.outlets, migration 20261229100000). Tolerant of the table
 * not existing yet: with no table there are no outlets and everything works as before.
 */

export type OutletRow = OutletInfo & {
  code: string;
  buyingMode: OutletBuyingMode;
  booksMode: OutletBooksMode;
  booksModeFrom: string | null;
  fbOutletId: string | null;
  receiptHeader: string | null;
  receiptFooter: string | null;
  createdAt: string;
  pausedAt: string | null;
};

const COLUMNS = "id, name, code, template, status, buying_mode, books_mode, books_mode_from, fb_outlet_id, receipt_header, receipt_footer, created_at, paused_at";

export const outletsTableMissing = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /hotel\.outlets|relation .*outlets/i.test(error.message ?? "")));

function toRow(r: Record<string, unknown>): OutletRow {
  return {
    id: String(r.id),
    name: String(r.name),
    code: String(r.code),
    template: r.template as OutletTemplate,
    status: (r.status === "paused" ? "paused" : "active") as OutletStatus,
    buyingMode: (r.buying_mode === "hotel" ? "hotel" : "own") as OutletBuyingMode,
    booksMode: (r.books_mode === "separate" ? "separate" : "hotel") as OutletBooksMode,
    booksModeFrom: typeof r.books_mode_from === "string" ? r.books_mode_from : null,
    fbOutletId: typeof r.fb_outlet_id === "string" ? r.fb_outlet_id : null,
    receiptHeader: typeof r.receipt_header === "string" ? r.receipt_header : null,
    receiptFooter: typeof r.receipt_footer === "string" ? r.receipt_footer : null,
    createdAt: String(r.created_at),
    pausedAt: typeof r.paused_at === "string" ? r.paused_at : null,
  };
}

async function readOutlets(service: SupabaseClient, tenantId: string): Promise<OutletRow[]> {
  const { data, error } = await service.schema("hotel").from("outlets").select(COLUMNS).eq("tenant_id", tenantId).order("name");
  if (error || !data) return [];
  return data.map((r) => toRow(r as Record<string, unknown>));
}

const cachedOutlets = cache((tenantId: string) => readOutlets(createServerSupabaseClient(), tenantId));

/** The hotel's outlets, by name. Pass no client to share the per-request cache. */
export async function loadOutlets(tenantId: string, service?: SupabaseClient): Promise<OutletRow[]> {
  try {
    return service ? await readOutlets(service, tenantId) : await cachedOutlets(tenantId);
  } catch {
    return [];
  }
}

/** Only what the menu and labels need. */
export const outletInfos = (rows: readonly OutletRow[]): OutletInfo[] => rows.map(({ id, name, template, status }) => ({ id, name, template, status }));

export async function loadOutlet(tenantId: string, outletId: string, service?: SupabaseClient): Promise<OutletRow | null> {
  return (await loadOutlets(tenantId, service)).find((o) => o.id === outletId) ?? null;
}

export async function outletsAvailable(service: SupabaseClient): Promise<boolean> {
  const { error } = await service.schema("hotel").from("outlets").select("id", { head: true, count: "exact" }).limit(1);
  return !outletsTableMissing(error);
}

function slugCode(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "outlet"
  );
}

export type OutletInput = {
  name: string;
  template: OutletTemplate;
  buyingMode: OutletBuyingMode;
  booksMode: OutletBooksMode;
  receiptHeader?: string | null;
  receiptFooter?: string | null;
};

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

const friendly = (error: { code?: string; message?: string }) => {
  if (outletsTableMissing(error)) return "Points of sale aren't switched on for this hotel yet. The database update hasn't been run.";
  if (error.code === "23505") return "Another point of sale already has that name.";
  return error.message ?? "Unable to save.";
};

/** The day after the hotel's current business date (books mode changes count from then; plan decision 4). */
async function nextBusinessDay(service: SupabaseClient, tenantId: string) {
  return addDaysToDate(await postingDate(service, tenantId), 1);
}

export async function createOutlet(service: SupabaseClient, tenantId: string, userId: string, input: OutletInput): Promise<Result<OutletRow>> {
  const existing = await readOutlets(service, tenantId);
  const base = slugCode(input.name);
  let code = base;
  for (let n = 2; existing.some((o) => o.code === code); n++) code = `${base.slice(0, 28)}_${n}`;
  const { data, error } = await service
    .schema("hotel")
    .from("outlets")
    .insert({
      tenant_id: tenantId,
      name: input.name.trim(),
      code,
      template: input.template,
      buying_mode: input.buyingMode,
      books_mode: input.booksMode,
      receipt_header: input.receiptHeader?.trim() || null,
      receipt_footer: input.receiptFooter?.trim() || null,
      created_by: userId,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) return { ok: false, error: friendly(error ?? {}) };
  // A Bar / food point of sale gets its own F&B outlet straight away (Phase 9).
  return { ok: true, value: await linkFbOutlet(service, tenantId, toRow(data as Record<string, unknown>)) };
}

/** Name, switches and receipt text. The template is fixed once created: its records depend on it. */
export async function updateOutlet(
  service: SupabaseClient,
  tenantId: string,
  outlet: OutletRow,
  input: Omit<OutletInput, "template">,
): Promise<Result<OutletRow>> {
  const patch: Record<string, unknown> = {
    name: input.name.trim(),
    buying_mode: input.buyingMode,
    receipt_header: input.receiptHeader?.trim() || null,
    receipt_footer: input.receiptFooter?.trim() || null,
    updated_at: new Date().toISOString(),
  };
  let switched = false;
  if (input.booksMode !== outlet.booksMode) {
    patch.books_mode = input.booksMode;
    patch.books_mode_from = await nextBusinessDay(service, tenantId);
    // Today's events stay in the books that apply today; the new books count from the next business day (accounting, Phase 5).
    const today = await postingDate(service, tenantId);
    const { data: before } = await service.schema("hotel").from("outlets").select("books_mode_before").eq("tenant_id", tenantId).eq("id", outlet.id).maybeSingle();
    const prior = before?.books_mode_before === "hotel" || before?.books_mode_before === "separate" ? before.books_mode_before : null;
    patch.books_mode_before = outlet.booksModeFrom && prior && today < outlet.booksModeFrom ? prior : outlet.booksMode;
    switched = true;
  }
  let { data, error } = await service.schema("hotel").from("outlets").update(patch).eq("tenant_id", tenantId).eq("id", outlet.id).select(COLUMNS).single();
  // Before the outlet accounting update has run there is no books_mode_before column: save the switch without it.
  if (error && switched && /books_mode_before/.test(error.message ?? "")) {
    delete patch.books_mode_before;
    ({ data, error } = await service.schema("hotel").from("outlets").update(patch).eq("tenant_id", tenantId).eq("id", outlet.id).select(COLUMNS).single());
  }
  if (error || !data) return { ok: false, error: friendly(error ?? {}) };
  const saved = toRow(data as Record<string, unknown>);
  await syncFbOutlet(service, tenantId, saved);
  return { ok: true, value: saved };
}

export async function setOutletStatus(service: SupabaseClient, tenantId: string, userId: string, outletId: string, status: OutletStatus): Promise<Result<OutletRow>> {
  const now = new Date().toISOString();
  const { data, error } = await service
    .schema("hotel")
    .from("outlets")
    .update(status === "paused" ? { status, paused_at: now, paused_by: userId, updated_at: now } : { status, paused_at: null, paused_by: null, updated_at: now })
    .eq("tenant_id", tenantId)
    .eq("id", outletId)
    .select(COLUMNS)
    .single();
  if (error || !data) return { ok: false, error: friendly(error ?? {}) };
  const saved = toRow(data as Record<string, unknown>);
  await syncFbOutlet(service, tenantId, saved);
  return { ok: true, value: saved };
}

/** Number of logins (any status) that hold this outlet as their department. */
export async function countOutletLogins(service: SupabaseClient, tenantId: string, outletId: string): Promise<number> {
  const { count } = await service
    .schema("hotel")
    .from("memberships")
    .select("user_id", { head: true, count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("department_role", outletKey(outletId));
  return count ?? 0;
}

/**
 * Deletes an outlet only while it has no history: no login, merge or product. Later phases (stock, sales) add
 * their own tables to this check. Anything else: pause instead.
 */
export async function deleteOutletIfUnused(service: SupabaseClient, tenantId: string, outletId: string): Promise<Result<null>> {
  const key = outletKey(outletId);
  if ((await countOutletLogins(service, tenantId, outletId)) > 0) {
    return { ok: false, status: 409, error: "This point of sale has logins. Pause it instead; its history stays." };
  }
  const merges = await service.schema("hotel").from("department_merges").select("id").eq("tenant_id", tenantId).or(`host_role.eq.${key},absorbed_role.eq.${key}`);
  if ((merges.data ?? []).length > 0) {
    return { ok: false, status: 409, error: "This point of sale is in a department merge. Remove the merge first, or pause it." };
  }
  if (await outletHasProducts(service, tenantId, outletId)) {
    return { ok: false, status: 409, error: "This point of sale has products. Pause it instead; its records stay." };
  }
  const fbOutletId = (await readOutlets(service, tenantId)).find((o) => o.id === outletId)?.fbOutletId ?? null;
  if (fbOutletId && (await fbOutletHasOrders(service, tenantId, fbOutletId))) {
    return { ok: false, status: 409, error: "This point of sale has orders. Pause it instead; its records stay." };
  }
  const { error } = await service.schema("hotel").from("outlets").delete().eq("tenant_id", tenantId).eq("id", outletId);
  if (error) return { ok: false, error: friendly(error) };
  // Its F&B outlet (menu and tables, no orders) goes with it.
  if (fbOutletId) await deleteFbOutlet(service, tenantId, fbOutletId);
  return { ok: true, value: null };
}
