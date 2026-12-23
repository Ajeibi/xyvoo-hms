import type { SupabaseClient } from "@supabase/supabase-js";
import { findFixedAssetItem, postStockMovement, resolveInventoryItemDisplay } from "@/lib/hms/inventory-stock";
import { chunks, fetchAll } from "@/lib/hms/guest-metrics";
import { getAccountIdByCode } from "@/lib/hms/chart-of-accounts";
import { normalizeAccountsDepartment, postJournalEntry } from "@/lib/hms/journal-entries";
import type {
  InventoryRequisitionRow,
  InventoryRequisitionStatus,
  InventoryRequisitionWithLines,
} from "@/lib/hms/inventory-types";

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}

function requisitionNumber() {
  return `REQ-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

function mapRequisition(r: Record<string, unknown>): InventoryRequisitionRow {
  return {
    id: r.id as string,
    tenant_id: r.tenant_id as string,
    requisition_number: r.requisition_number as string,
    requesting_department: r.requesting_department as string,
    from_location_id: r.from_location_id as string,
    status: r.status as InventoryRequisitionStatus,
    requested_by: r.requested_by as string,
    approved_by: (r.approved_by as string) ?? null,
    notes: (r.notes as string) ?? null,
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
  };
}

async function attachLinesAndLocation(
  supabase: SupabaseClient,
  tenantId: string,
  requisitions: InventoryRequisitionRow[],
): Promise<InventoryRequisitionWithLines[]> {
  if (!requisitions.length) return [];
  const reqIds = requisitions.map((r) => r.id);
  const locationIds = [...new Set(requisitions.map((r) => r.from_location_id))];

  const [{ data: lines }, { data: locations }] = await Promise.all([
    supabase.schema("hotel").from("inventory_requisition_lines").select("*").in("requisition_id", reqIds),
    supabase.schema("hotel").from("inventory_locations").select("id,name").eq("tenant_id", tenantId).in("id", locationIds),
  ]);

  const itemIds = [...new Set((lines ?? []).map((l) => l.item_id as string))];
  const itemById = await resolveInventoryItemDisplay(supabase, tenantId, itemIds);
  const locationById = new Map((locations ?? []).map((l) => [l.id as string, l.name as string]));
  const linesByReq = new Map<string, InventoryRequisitionWithLines["lines"]>();
  for (const l of lines ?? []) {
    const item = itemById.get(l.item_id as string);
    const list = linesByReq.get(l.requisition_id as string) ?? [];
    list.push({
      id: l.id as string,
      tenant_id: l.tenant_id as string,
      requisition_id: l.requisition_id as string,
      item_id: l.item_id as string,
      qty_requested: num(l.qty_requested),
      qty_issued: num(l.qty_issued),
      created_at: l.created_at as string,
      item_name: item?.name ?? "Unknown item",
      item_sku: item?.sku ?? "",
      unit_of_measure: item?.unit_of_measure ?? "—",
    });
    linesByReq.set(l.requisition_id as string, list);
  }

  return requisitions.map((r) => ({
    ...r,
    from_location_name: locationById.get(r.from_location_id) ?? "Store",
    lines: linesByReq.get(r.id) ?? [],
  }));
}

export const REQUISITION_PAGE_SIZE = 50;

export type RequisitionPage = {
  requisitions: InventoryRequisitionWithLines[];
  /** How many match the status and search, not only the ones sent. */
  total: number;
  /** Every request in the hotel by status, whatever is being searched. */
  counts: Record<"all" | InventoryRequisitionStatus, number>;
};

type RequisitionIndexRow = Pick<InventoryRequisitionRow, "id" | "status" | "requisition_number" | "requesting_department" | "from_location_id">;

/**
 * One page of requests, newest first, with true counts. A light list of every request answers the counts and the
 * search; only the page being shown gets its items loaded.
 */
export async function listRequisitionPage(
  supabase: SupabaseClient,
  tenantId: string,
  opts: { status?: InventoryRequisitionStatus[]; search?: string; offset?: number; limit?: number } = {},
): Promise<RequisitionPage> {
  const term = opts.search?.trim().toLowerCase() ?? "";
  const [index, matching] = await Promise.all([
    fetchAll<RequisitionIndexRow>((from, to) =>
      supabase
        .schema("hotel")
        .from("inventory_requisitions")
        .select("id,status,requisition_number,requesting_department,from_location_id")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    term ? findByStoreOrItem(supabase, tenantId, term) : null,
  ]);

  const counts: RequisitionPage["counts"] = { all: index.length, pending: 0, approved: 0, partially_issued: 0, issued: 0, rejected: 0, cancelled: 0 };
  for (const r of index) counts[r.status]++;

  const found = index.filter(
    (r) =>
      (!opts.status?.length || opts.status.includes(r.status)) &&
      (!matching ||
        r.requisition_number.toLowerCase().includes(term) ||
        r.requesting_department.toLowerCase().includes(term) ||
        matching.locationIds.has(r.from_location_id) ||
        matching.requisitionIds.has(r.id)),
  );
  const offset = opts.offset ?? 0;
  const ids = found.slice(offset, offset + (opts.limit ?? REQUISITION_PAGE_SIZE)).map((r) => r.id);

  const pages = await Promise.all(
    chunks(ids).map(async (part) => {
      const { data } = await supabase.schema("hotel").from("inventory_requisitions").select("*").eq("tenant_id", tenantId).in("id", part);
      return attachLinesAndLocation(supabase, tenantId, (data ?? []).map((r) => mapRequisition(r as Record<string, unknown>)));
    }),
  );
  const byId = new Map(pages.flat().map((r) => [r.id, r]));
  return { requisitions: ids.map((id) => byId.get(id)).filter((r): r is InventoryRequisitionWithLines => Boolean(r)), total: found.length, counts };
}

/** Requests that match a search through their store's name or an item on them. */
async function findByStoreOrItem(supabase: SupabaseClient, tenantId: string, term: string) {
  const [{ data: locations }, items] = await Promise.all([
    supabase.schema("hotel").from("inventory_locations").select("id,name").eq("tenant_id", tenantId),
    fetchAll<{ id: string; name: string; sku: string | null }>((from, to) =>
      supabase.schema("hotel").from("inventory_items").select("id,name,sku").eq("tenant_id", tenantId).order("id").range(from, to),
    ),
  ]);
  const itemIds = items.filter((i) => i.name.toLowerCase().includes(term) || (i.sku ?? "").toLowerCase().includes(term)).map((i) => i.id);
  const lines = await Promise.all(
    chunks(itemIds).map((part) =>
      fetchAll<{ requisition_id: string }>((from, to) =>
        supabase.schema("hotel").from("inventory_requisition_lines").select("requisition_id").eq("tenant_id", tenantId).in("item_id", part).order("id").range(from, to),
      ),
    ),
  );
  return {
    locationIds: new Set((locations ?? []).filter((l) => (l.name as string).toLowerCase().includes(term)).map((l) => l.id as string)),
    requisitionIds: new Set(lines.flat().map((l) => l.requisition_id)),
  };
}

export async function getRequisitionById(supabase: SupabaseClient, tenantId: string, requisitionId: string) {
  const { data } = await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .select("*")
    .eq("id", requisitionId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!data) return null;
  const [full] = await attachLinesAndLocation(supabase, tenantId, [mapRequisition(data as Record<string, unknown>)]);
  return full ?? null;
}

export async function createRequisition(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    requestingDepartment: string;
    fromLocationId: string;
    requestedBy: string;
    notes?: string;
    lines: { itemId: string; qty: number }[];
  },
) {
  if (!params.lines.length) return { requisition: null, error: "Add at least one item." };

  const fixedAssetName = await findFixedAssetItem(supabase, params.tenantId, params.lines.map((l) => l.itemId));
  if (fixedAssetName) {
    return { requisition: null, error: `${fixedAssetName} is a fixed asset — record it on your asset register, not through requisitions.` };
  }

  const { data: req, error } = await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .insert({
      tenant_id: params.tenantId,
      requisition_number: requisitionNumber(),
      requesting_department: params.requestingDepartment,
      from_location_id: params.fromLocationId,
      requested_by: params.requestedBy,
      notes: params.notes?.trim() || null,
      status: "pending",
    })
    .select("*")
    .single();

  if (error || !req) return { requisition: null, error: error?.message ?? "Could not create requisition." };

  const { error: linesError } = await supabase.schema("hotel").from("inventory_requisition_lines").insert(
    params.lines.map((l) => ({
      tenant_id: params.tenantId,
      requisition_id: req.id,
      item_id: l.itemId,
      qty_requested: l.qty,
    })),
  );
  if (linesError) return { requisition: null, error: linesError.message };

  const full = await getRequisitionById(supabase, params.tenantId, req.id as string);
  return { requisition: full, error: null };
}

export async function approveRequisition(supabase: SupabaseClient, tenantId: string, requisitionId: string, approvedBy: string) {
  const { data, error } = await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .update({ status: "approved", approved_by: approvedBy, updated_at: new Date().toISOString() })
    .eq("id", requisitionId)
    .eq("tenant_id", tenantId)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: error?.message ?? "Could not approve requisition." };
  return { error: null };
}

export async function rejectRequisition(supabase: SupabaseClient, tenantId: string, requisitionId: string, approvedBy: string) {
  const { data, error } = await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .update({ status: "rejected", approved_by: approvedBy, updated_at: new Date().toISOString() })
    .eq("id", requisitionId)
    .eq("tenant_id", tenantId)
    .in("status", ["pending", "approved"])
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: error?.message ?? "Could not reject requisition." };
  return { error: null };
}

export async function issueRequisition(
  supabase: SupabaseClient,
  tenantId: string,
  requisitionId: string,
  performedBy: string,
  lineIssues: { lineId: string; qtyIssued: number }[],
) {
  const requisition = await getRequisitionById(supabase, tenantId, requisitionId);
  if (!requisition) return { error: "Requisition not found." };
  if (!["approved", "partially_issued"].includes(requisition.status)) {
    return { error: "Requisition must be approved before issuing." };
  }

  const fixedAssetName = await findFixedAssetItem(
    supabase,
    tenantId,
    lineIssues.map((issue) => requisition.lines.find((l) => l.id === issue.lineId)?.item_id).filter((id): id is string => Boolean(id)),
  );
  if (fixedAssetName) {
    return { error: `${fixedAssetName} is a fixed asset — record it on your asset register, not through requisitions.` };
  }

  // Resolved and validated up front — before any stock moves — so a misconfigured chart of
  // accounts can never leave this issue partially posted to stock with no possible ledger
  // entry, mirroring the same guard used for Procurement receiving.
  const willIssueAnything = lineIssues.some((issue) => {
    const line = requisition.lines.find((l) => l.id === issue.lineId);
    return line && issue.qtyIssued > 0 && line.qty_requested - line.qty_issued > 0;
  });
  let cogsAccounts: { cogsAccountId: string; inventoryAccountId: string } | null = null;
  if (willIssueAnything) {
    const [cogsAccountId, inventoryAccountId] = await Promise.all([
      getAccountIdByCode(supabase, tenantId, "5000"),
      getAccountIdByCode(supabase, tenantId, "1400"),
    ]);
    const missing = [
      ["Cost of Goods Sold (5000)", cogsAccountId],
      ["Inventory (1400)", inventoryAccountId],
    ].filter(([, id]) => !id);
    if (missing.length > 0) {
      return { error: `Missing required accounts: ${missing.map(([label]) => label).join(", ")}.` };
    }
    cogsAccounts = { cogsAccountId: cogsAccountId as string, inventoryAccountId: inventoryAccountId as string };
  }

  let issuedValue = 0;
  let bookingError: string | null = null;
  for (const issue of lineIssues) {
    if (issue.qtyIssued <= 0) continue;
    const line = requisition.lines.find((l) => l.id === issue.lineId);
    if (!line) continue;
    const remaining = line.qty_requested - line.qty_issued;
    const qtyToIssue = Math.min(issue.qtyIssued, remaining);
    if (qtyToIssue <= 0) continue;

    const result = await postStockMovement(supabase, {
      tenantId,
      itemId: line.item_id,
      locationId: requisition.from_location_id,
      movementType: "issue",
      qty: -qtyToIssue,
      referenceType: "requisition",
      referenceId: requisitionId,
      performedBy,
      note: `Issued to ${requisition.requesting_department}`,
    });
    if (result.error) return { error: result.error };
    issuedValue += qtyToIssue * num(result.movement?.unit_cost_at_movement);

    await supabase
      .schema("hotel")
      .from("inventory_requisition_lines")
      .update({ qty_issued: line.qty_issued + qtyToIssue })
      .eq("id", line.id);
  }

  // One entry per issueRequisition call (not per requisition) — a requisition can legitimately
  // be issued across several partial calls, each a distinct real issuance event, the same way
  // partial PO receiving works. `reference: requisitionId` still ties every entry back to it.
  if (cogsAccounts && issuedValue > 0) {
    const rounded = Math.round(issuedValue * 100) / 100;
    const posted = await postJournalEntry(supabase, {
      tenantId,
      entryDate: new Date().toISOString().slice(0, 10),
      memo: `Inventory issued — ${requisition.requisition_number}`,
      reference: requisitionId,
      createdBy: performedBy,
      lines: [
        {
          accountId: cogsAccounts.cogsAccountId,
          department: normalizeAccountsDepartment(requisition.requesting_department),
          debit: rounded,
          credit: 0,
        },
        {
          accountId: cogsAccounts.inventoryAccountId,
          department: normalizeAccountsDepartment(requisition.requesting_department),
          debit: 0,
          credit: rounded,
        },
      ],
    });
    if (!posted.ok) bookingError = posted.error;
  }

  const refreshed = await getRequisitionById(supabase, tenantId, requisitionId);
  if (!refreshed) return { error: "Requisition not found." };
  const fullyIssued = refreshed.lines.every((l) => l.qty_issued >= l.qty_requested);
  const anyIssued = refreshed.lines.some((l) => l.qty_issued > 0);

  await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .update({
      status: fullyIssued ? "issued" : anyIssued ? "partially_issued" : refreshed.status,
      updated_at: new Date().toISOString(),
    })
    .eq("id", requisitionId)
    .eq("tenant_id", tenantId);

  if (bookingError) return { error: `The stock was issued, but its cost isn't in the accounts: ${bookingError}` };
  return { error: null };
}

export async function cancelRequisition(supabase: SupabaseClient, tenantId: string, requisitionId: string) {
  const { data, error } = await supabase
    .schema("hotel")
    .from("inventory_requisitions")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", requisitionId)
    .eq("tenant_id", tenantId)
    .in("status", ["pending", "approved"])
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: error?.message ?? "Could not cancel requisition." };
  return { error: null };
}
