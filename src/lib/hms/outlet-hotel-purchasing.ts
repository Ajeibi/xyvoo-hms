import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { postingDate } from "@/lib/hms/business-date";
import { getAccountIdByCode } from "@/lib/hms/chart-of-accounts";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { notifyGoodsReceivedDiscrepancy } from "@/lib/hms/notification-rules";
import { bookOutletEventsSoon } from "@/lib/hms/outlet-accounting";
import { loadOutlet, type OutletRow } from "@/lib/hms/outlets";
import { cancelPurchaseOrder, createPurchaseOrder } from "@/lib/hms/procurement-orders";
import type { ProcurementReceiptLineInput, PurchaseOrderStatus, DiscrepancyType } from "@/lib/hms/procurement-types";
import { createVendorBill, getApAccountId } from "@/lib/hms/vendor-bills";

/*
 * Hotel purchasing for a point of sale (outlets plan, Phase 6; migration 20270106100000). An outlet whose
 * buying_mode is "hotel" asks for stock with a purchase request. Procurement turns the request into a purchase order
 * marked "deliver to outlet" (purchase_orders.outlet_id, each line naming the outlet product). Receiving that order
 * goes through outlet_receive_hotel_po: the goods land on the outlet's shelf at the price paid (weighted average cost,
 * movements history), never in a hotel store. The vendor bill is made as for any other order (Dr 1400 / Cr AP); the
 * outlet's accounting sweep then moves that stock onto the outlet's line (see outlet-accounting.ts, "hotel_delivery").
 */

type Svc = SupabaseClient;
type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
export type Actor = { userId: string; name: string };

const num = (v: unknown) => (v == null ? 0 : Number(v));
const round2 = (n: number) => Math.round(n * 100) / 100;
const missingTable = (e: { code?: string; message?: string } | null) => Boolean(e && /does not exist|could not find|PGRST205|PGRST204|42P01|42703/i.test(`${e.code} ${e.message}`));
export const HOTEL_PURCHASING_NOT_RUN = "Hotel purchasing isn't switched on yet. The database update (20270106100000_hms_outlet_hotel_purchasing) hasn't been run.";

export async function hotelPurchasingAvailable(service: Svc): Promise<boolean> {
  const { error } = await service.schema("hotel").from("outlet_purchase_requests").select("id", { head: true, count: "exact" }).limit(1);
  return !missingTable(error);
}

function errorMessage(message: string | undefined | null): string {
  const m = message ?? "";
  if (m.includes("OUTLET_PO_NOT_OPEN")) return "This order must be marked as ordered (and not fully received) before goods can be received.";
  if (m.includes("OUTLET_PO_LINE_UNKNOWN")) return "One of those lines isn't on this order.";
  if (m.includes("OUTLET_PO_UNKNOWN")) return "Purchase order not found.";
  if (m.includes("OUTLET_PO_NOTHING")) return "Enter a received quantity for at least one item.";
  if (m.includes("OUTLET_PO_TOO_MANY")) {
    const what = m.split("OUTLET_PO_TOO_MANY:")[1]?.trim();
    return `More was accepted than is still outstanding${what ? ` for ${what}` : ""}. Refresh: this delivery may already have been recorded.`;
  }
  if (m.includes("OUTLET_PRODUCT_UNKNOWN")) return "One of those products is no longer a stock item of the point of sale.";
  if (missingTable({ message: m })) return HOTEL_PURCHASING_NOT_RUN;
  return m || "Something went wrong.";
}

// --- requests: the outlet side --------------------------------------------------------------------------------

export type RequestStatus = "submitted" | "ordered" | "declined" | "withdrawn";
export type RequestStage = { label: string; tone: "blue" | "amber" | "green" | "red" | "slate" };

export type OutletPurchaseRequest = {
  id: string;
  reference: string;
  status: RequestStatus;
  stage: RequestStage;
  neededBy: string | null;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  declineReason: string | null;
  decidedByName: string | null;
  po: { id: string; number: string; status: PurchaseOrderStatus; expectedDate: string | null; vendorName: string | null } | null;
  lines: { id: string; productId: string; productName: string; unit: string; qty: number; received: number; note: string | null }[];
};

const DEAD_PO: PurchaseOrderStatus[] = ["rejected", "cancelled"];

/** What the outlet sees: the request's own status until it is ordered, then the order's. */
export function requestStage(status: RequestStatus, poStatus: PurchaseOrderStatus | null): RequestStage {
  if (status === "withdrawn") return { label: "Withdrawn", tone: "slate" };
  if (status === "declined") return { label: "Declined by purchasing", tone: "red" };
  if (status === "submitted" || !poStatus) return { label: "Waiting for purchasing", tone: "blue" };
  switch (poStatus) {
    case "draft":
    case "pending_approval":
      return { label: "Order awaiting approval", tone: "amber" };
    case "approved":
      return { label: "Order approved", tone: "blue" };
    case "ordered":
      return { label: "Ordered from the supplier", tone: "blue" };
    case "partially_received":
      return { label: "Part delivered", tone: "amber" };
    case "received":
    case "closed":
      return { label: "Delivered", tone: "green" };
    default:
      return { label: "Order cancelled, back with purchasing", tone: "amber" };
  }
}

type RequestRow = Record<string, unknown> & { outlet_purchase_request_lines?: Record<string, unknown>[] };

async function mapRequests(service: Svc, tenantId: string, rows: RequestRow[]): Promise<OutletPurchaseRequest[]> {
  if (!rows.length) return [];
  const db = service.schema("hotel");
  const productIds = [...new Set(rows.flatMap((r) => (r.outlet_purchase_request_lines ?? []).map((l) => String(l.product_id))))];
  const poIds = [...new Set(rows.map((r) => r.po_id as string | null).filter((x): x is string => Boolean(x)))];
  const [{ data: products }, { data: pos }, { data: poLines }] = await Promise.all([
    productIds.length ? db.from("outlet_products").select("id, name, unit").eq("tenant_id", tenantId).in("id", productIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    poIds.length ? db.from("purchase_orders").select("id, po_number, status, expected_delivery_date, vendor_id").eq("tenant_id", tenantId).in("id", poIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    poIds.length ? db.from("purchase_order_lines").select("po_id, outlet_product_id, quantity_received").in("po_id", poIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);
  const vendorIds = [...new Set((pos ?? []).map((p) => String(p.vendor_id)))];
  const { data: vendors } = vendorIds.length ? await db.from("vendors").select("id, name").in("id", vendorIds) : { data: [] as Record<string, unknown>[] };
  const productById = new Map((products ?? []).map((p) => [String(p.id), p]));
  const poById = new Map((pos ?? []).map((p) => [String(p.id), p]));
  const vendorName = new Map((vendors ?? []).map((v) => [String(v.id), String(v.name)]));
  const received = new Map<string, number>();
  for (const l of poLines ?? []) {
    const key = `${l.po_id}:${l.outlet_product_id}`;
    received.set(key, (received.get(key) ?? 0) + num(l.quantity_received));
  }

  return rows.map((r) => {
    const status = String(r.status) as RequestStatus;
    const po = r.po_id ? poById.get(String(r.po_id)) : undefined;
    const poStatus = po ? (String(po.status) as PurchaseOrderStatus) : null;
    return {
      id: String(r.id),
      reference: String(r.reference),
      status,
      stage: requestStage(status, poStatus),
      neededBy: (r.needed_by as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      createdAt: String(r.created_at),
      createdByName: (r.created_by_name as string | null) ?? null,
      declineReason: (r.decline_reason as string | null) ?? null,
      decidedByName: (r.decided_by_name as string | null) ?? null,
      po: po
        ? { id: String(po.id), number: String(po.po_number), status: poStatus as PurchaseOrderStatus, expectedDate: (po.expected_delivery_date as string | null) ?? null, vendorName: vendorName.get(String(po.vendor_id)) ?? null }
        : null,
      lines: (r.outlet_purchase_request_lines ?? []).map((l) => {
        const p = productById.get(String(l.product_id));
        return {
          id: String(l.id),
          productId: String(l.product_id),
          productName: p ? String(p.name) : "Product",
          unit: p ? String(p.unit ?? "") : "",
          qty: num(l.qty),
          received: po && !DEAD_PO.includes(poStatus as PurchaseOrderStatus) ? received.get(`${po.id}:${l.product_id}`) ?? 0 : 0,
          note: (l.note as string | null) ?? null,
        };
      }),
    };
  });
}

const REQUEST_SELECT = "*, outlet_purchase_request_lines(id, product_id, qty, note)";

export async function listOutletRequests(service: Svc, tenantId: string, outletId: string, limit = 100): Promise<OutletPurchaseRequest[]> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_purchase_requests")
    .select(REQUEST_SELECT)
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return [];
  return mapRequests(service, tenantId, (data ?? []) as RequestRow[]);
}

const qty = z.coerce.number().finite().positive("Enter a quantity above 0.").max(1_000_000);
export const RequestSchema = z.object({
  neededBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().trim().max(500).optional(),
  lines: z
    .array(z.object({ productId: z.string().uuid(), qty, note: z.string().trim().max(200).optional() }))
    .min(1, "Add at least one product.")
    .max(200),
});
export type RequestInput = z.infer<typeof RequestSchema>;

function requestReference() {
  return `REQ-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

/** The HOD asks the hotel's purchasing team for stock. Only for an outlet the hotel buys for. */
export async function createOutletRequest(service: Svc, tenantId: string, outlet: OutletRow, actor: Actor, input: RequestInput): Promise<Result<OutletPurchaseRequest>> {
  if (outlet.buyingMode !== "hotel") return { ok: false, error: "This point of sale buys from its own suppliers. Record deliveries on this page instead.", status: 409 };
  if (outlet.template === "fnb") return { ok: false, error: "Bar / food outlets order through F&B.", status: 409 };
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  if (ids.length !== input.lines.length) return { ok: false, error: "Each product can only be on the request once." };
  const db = service.schema("hotel");
  const { data: products } = await db.from("outlet_products").select("id, kind, active").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).in("id", ids);
  const ok = new Set((products ?? []).filter((p) => p.active && (p.kind === "stock" || p.kind === "consumable")).map((p) => String(p.id)));
  if (ids.some((id) => !ok.has(id))) return { ok: false, error: "One of those products isn't an active stock item of this point of sale." };

  const { data: row, error } = await db
    .from("outlet_purchase_requests")
    .insert({ tenant_id: tenantId, outlet_id: outlet.id, reference: requestReference(), needed_by: input.neededBy || null, note: input.note || null, created_by: actor.userId, created_by_name: actor.name })
    .select("id")
    .single();
  if (error || !row) return { ok: false, error: errorMessage(error?.message) };
  const { error: linesError } = await db
    .from("outlet_purchase_request_lines")
    .insert(input.lines.map((l) => ({ request_id: row.id, product_id: l.productId, qty: l.qty, note: l.note || null })));
  if (linesError) {
    await db.from("outlet_purchase_requests").delete().eq("id", row.id);
    return { ok: false, error: errorMessage(linesError.message) };
  }
  const [made] = await listRequestsByIds(service, tenantId, [String(row.id)]);
  return made ? { ok: true, value: made } : { ok: false, error: "Unable to read the request back." };
}

async function listRequestsByIds(service: Svc, tenantId: string, ids: string[]) {
  const { data } = await service.schema("hotel").from("outlet_purchase_requests").select(REQUEST_SELECT).eq("tenant_id", tenantId).in("id", ids);
  return mapRequests(service, tenantId, (data ?? []) as RequestRow[]);
}

/** The outlet takes back a request purchasing hasn't ordered yet. */
export async function withdrawOutletRequest(service: Svc, tenantId: string, outletId: string, requestId: string, actor: Actor): Promise<Result<OutletPurchaseRequest>> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlet_purchase_requests")
    .update({ status: "withdrawn", decided_by: actor.userId, decided_by_name: actor.name, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("outlet_id", outletId)
    .eq("id", requestId)
    .eq("status", "submitted")
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: errorMessage(error.message) };
  if (!data) return { ok: false, error: "Only a request purchasing hasn't ordered yet can be withdrawn.", status: 409 };
  const [r] = await listRequestsByIds(service, tenantId, [requestId]);
  return r ? { ok: true, value: r } : { ok: false, error: "Unable to read the request back." };
}

// --- requests: the Procurement side -----------------------------------------------------------------------------

export type ProcurementOutletRequest = {
  id: string;
  reference: string;
  outletId: string;
  outletName: string;
  neededBy: string | null;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  /** Its earlier order was rejected or cancelled, so it is waiting again. */
  reopened: { poNumber: string; poStatus: PurchaseOrderStatus } | null;
  lines: { id: string; productId: string; name: string; unit: string; qty: number; lastCost: number; note: string | null }[];
};

/** Outlet requests waiting for an order: new ones, and ones whose order was rejected or cancelled. */
export async function listOutletRequestsForProcurement(service: Svc, tenantId: string): Promise<ProcurementOutletRequest[]> {
  const db = service.schema("hotel");
  const { data, error } = await db.from("outlet_purchase_requests").select(REQUEST_SELECT).eq("tenant_id", tenantId).in("status", ["submitted", "ordered"]).order("created_at", { ascending: true }).limit(500);
  if (error || !data?.length) return [];
  const rows = data as RequestRow[];
  const poIds = [...new Set(rows.map((r) => r.po_id as string | null).filter((x): x is string => Boolean(x)))];
  const { data: pos } = poIds.length ? await db.from("purchase_orders").select("id, po_number, status").in("id", poIds) : { data: [] as Record<string, unknown>[] };
  const poById = new Map((pos ?? []).map((p) => [String(p.id), p]));
  const waiting = rows.filter((r) => {
    if (r.status === "submitted") return true;
    const po = r.po_id ? poById.get(String(r.po_id)) : undefined;
    return !po || DEAD_PO.includes(String(po.status) as PurchaseOrderStatus);
  });
  if (!waiting.length) return [];

  const productIds = [...new Set(waiting.flatMap((r) => (r.outlet_purchase_request_lines ?? []).map((l) => String(l.product_id))))];
  const [{ data: products }, { data: outlets }] = await Promise.all([
    db.from("outlet_products").select("id, name, unit, avg_cost").eq("tenant_id", tenantId).in("id", productIds),
    db.from("outlets").select("id, name").eq("tenant_id", tenantId).in("id", [...new Set(waiting.map((r) => String(r.outlet_id)))]),
  ]);
  const productById = new Map((products ?? []).map((p) => [String(p.id), p]));
  const outletName = new Map((outlets ?? []).map((o) => [String(o.id), String(o.name)]));

  return waiting.map((r) => {
    const po = r.po_id ? poById.get(String(r.po_id)) : undefined;
    return {
      id: String(r.id),
      reference: String(r.reference),
      outletId: String(r.outlet_id),
      outletName: outletName.get(String(r.outlet_id)) ?? "Point of sale",
      neededBy: (r.needed_by as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      createdAt: String(r.created_at),
      createdByName: (r.created_by_name as string | null) ?? null,
      reopened: r.status === "ordered" && po ? { poNumber: String(po.po_number), poStatus: String(po.status) as PurchaseOrderStatus } : null,
      lines: (r.outlet_purchase_request_lines ?? []).map((l) => {
        const p = productById.get(String(l.product_id));
        return {
          id: String(l.id),
          productId: String(l.product_id),
          name: p ? String(p.name) : "Product",
          unit: p ? String(p.unit ?? "") : "",
          qty: num(l.qty),
          lastCost: num(p?.avg_cost),
          note: (l.note as string | null) ?? null,
        };
      }),
    };
  });
}

export const OrderFromRequestSchema = z.object({
  requestId: z.string().uuid(),
  vendorId: z.string().uuid(),
  expectedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(2000).optional(),
  lines: z
    .array(z.object({ requestLineId: z.string().uuid(), qty: z.coerce.number().finite().min(0).max(1_000_000), unitCost: z.coerce.number().finite().min(0).max(1_000_000_000) }))
    .min(1),
});
export type OrderFromRequestInput = z.infer<typeof OrderFromRequestSchema>;

/**
 * Procurement turns an outlet request into a purchase order marked "deliver to outlet". The order goes through the
 * usual approval thresholds (department = the outlet's name). A line with quantity 0 is left off the order.
 */
export async function createPoFromOutletRequest(service: Svc, tenantId: string, actor: Actor, input: OrderFromRequestInput): Promise<Result<{ poId: string; poNumber: string }>> {
  const db = service.schema("hotel");
  const open = (await listOutletRequestsForProcurement(service, tenantId)).find((r) => r.id === input.requestId);
  if (!open) return { ok: false, error: "This request is no longer waiting for an order.", status: 409 };
  const outlet = await loadOutlet(tenantId, open.outletId, service);
  if (!outlet) return { ok: false, error: "Unknown point of sale.", status: 404 };

  const lineById = new Map(open.lines.map((l) => [l.id, l]));
  const lines = input.lines
    .filter((l) => l.qty > 0)
    .map((l) => {
      const req = lineById.get(l.requestLineId);
      return req ? { outletProductId: req.productId, description: `${req.name}${req.unit ? ` (${req.unit})` : ""}`, quantity: l.qty, unitCost: l.unitCost } : null;
    });
  if (lines.some((l) => l === null)) return { ok: false, error: "One of those lines isn't on the request." };
  if (!lines.length) return { ok: false, error: "Order at least one product." };

  const { data: vendor } = await db.from("vendors").select("id, status").eq("tenant_id", tenantId).eq("id", input.vendorId).maybeSingle();
  if (!vendor) return { ok: false, error: "Unknown vendor." };
  if (vendor.status === "blacklisted" || vendor.status === "inactive") return { ok: false, error: "That vendor can't be ordered from." };

  const made = await createPurchaseOrder(service, {
    tenantId,
    vendorId: input.vendorId,
    department: outlet.name,
    expectedDeliveryDate: input.expectedDeliveryDate,
    notes: [`Deliver to ${outlet.name} (request ${open.reference}).`, input.notes].filter(Boolean).join(" "),
    isManual: false,
    requestedBy: undefined,
    createdBy: actor.userId,
    outletId: outlet.id,
    outletRequestId: open.id,
    lines: lines as NonNullable<(typeof lines)[number]>[],
  });
  if (made.error || !made.order) return { ok: false, error: made.error ?? "Could not create the purchase order." };

  // Take the request; if someone else ordered it in the meantime, the new order is cancelled again.
  let take = db
    .from("outlet_purchase_requests")
    .update({ status: "ordered", po_id: made.order.id, decline_reason: null, decided_by: actor.userId, decided_by_name: actor.name, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("id", open.id);
  take = open.reopened ? take.eq("status", "ordered") : take.eq("status", "submitted");
  const { data: taken } = await take.select("id").maybeSingle();
  if (!taken) {
    await cancelPurchaseOrder(service, tenantId, made.order.id, actor.userId);
    return { ok: false, error: "Someone else has just ordered this request.", status: 409 };
  }
  await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "outlet_request_ordered", entityType: "outlet_purchase_request", entityId: open.id, after: { po_number: made.order.po_number, outlet: outlet.name } });
  return { ok: true, value: { poId: made.order.id, poNumber: made.order.po_number } };
}

export async function declineOutletRequest(service: Svc, tenantId: string, actor: Actor, requestId: string, reason: string): Promise<Result<null>> {
  const open = (await listOutletRequestsForProcurement(service, tenantId)).find((r) => r.id === requestId);
  if (!open) return { ok: false, error: "This request is no longer waiting for an order.", status: 409 };
  const { data } = await service
    .schema("hotel")
    .from("outlet_purchase_requests")
    .update({ status: "declined", decline_reason: reason.trim(), decided_by: actor.userId, decided_by_name: actor.name, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("id", requestId)
    .in("status", ["submitted", "ordered"])
    .select("id")
    .maybeSingle();
  if (!data) return { ok: false, error: "This request is no longer waiting for an order.", status: 409 };
  await writeAuditLog({ tenantId, actorUserId: actor.userId, action: "outlet_request_declined", entityType: "outlet_purchase_request", entityId: requestId, after: { reason: reason.trim(), outlet: open.outletName } });
  return { ok: true, value: null };
}

// --- receiving a "deliver to outlet" order -------------------------------------------------------------------------

export type OutletReceiptLine = {
  poLineId: string;
  productId: string;
  description: string;
  qtyReceived: number;
  qtyRejected: number;
  qtyAccepted: number;
  unitCost: number;
  discrepancyType: DiscrepancyType;
  qualityPassed: boolean;
  qualityNotes: string | null;
};

export type OutletPoReceipt = {
  id: string;
  receiptNumber: string;
  outletId: string;
  outletName: string;
  poId: string;
  poNumber: string | null;
  vendorId: string | null;
  vendorName: string | null;
  receivedBy: string;
  notes: string | null;
  createdAt: string;
  value: number;
  hasDiscrepancy: boolean;
  lines: OutletReceiptLine[];
};

function mapReceiptLines(raw: unknown): OutletReceiptLine[] {
  return (Array.isArray(raw) ? raw : []).map((l: Record<string, unknown>) => ({
    poLineId: String(l.po_line_id),
    productId: String(l.product_id),
    description: String(l.description ?? "Product"),
    qtyReceived: num(l.qty_received),
    qtyRejected: num(l.qty_rejected),
    qtyAccepted: num(l.qty_accepted),
    unitCost: num(l.unit_cost),
    discrepancyType: (String(l.discrepancy_type ?? "none") as DiscrepancyType) || "none",
    qualityPassed: l.quality_passed !== false,
    qualityNotes: (l.quality_notes as string | null) ?? null,
  }));
}

/** Recent receipts of "deliver to outlet" orders, for Procurement's receiving list. Empty before the migration. */
export async function listOutletPoReceipts(service: Svc, tenantId: string, opts: { limit?: number; outletId?: string; receiptId?: string } = {}): Promise<OutletPoReceipt[]> {
  const db = service.schema("hotel");
  let q = db.from("outlet_po_receipts").select("*").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(opts.limit ?? 50);
  if (opts.outletId) q = q.eq("outlet_id", opts.outletId);
  if (opts.receiptId) q = q.eq("id", opts.receiptId);
  const { data, error } = await q;
  if (error || !data?.length) return [];
  const poIds = [...new Set(data.map((r) => String(r.po_id)))];
  const outletIds = [...new Set(data.map((r) => String(r.outlet_id)))];
  const [{ data: pos }, { data: outlets }] = await Promise.all([
    db.from("purchase_orders").select("id, po_number, vendor_id").in("id", poIds),
    db.from("outlets").select("id, name").in("id", outletIds),
  ]);
  const vendorIds = [...new Set((pos ?? []).map((p) => String(p.vendor_id)))];
  const { data: vendors } = vendorIds.length ? await db.from("vendors").select("id, name").in("id", vendorIds) : { data: [] as Record<string, unknown>[] };
  const poById = new Map((pos ?? []).map((p) => [String(p.id), p]));
  const outletName = new Map((outlets ?? []).map((o) => [String(o.id), String(o.name)]));
  const vendorName = new Map((vendors ?? []).map((v) => [String(v.id), String(v.name)]));
  return data.map((r) => {
    const po = poById.get(String(r.po_id));
    return {
      id: String(r.id),
      receiptNumber: String(r.receipt_number),
      outletId: String(r.outlet_id),
      outletName: outletName.get(String(r.outlet_id)) ?? "Point of sale",
      poId: String(r.po_id),
      poNumber: po ? String(po.po_number) : null,
      vendorId: po ? String(po.vendor_id) : null,
      vendorName: po ? vendorName.get(String(po.vendor_id)) ?? null : null,
      receivedBy: String(r.received_by ?? ""),
      notes: (r.notes as string | null) ?? null,
      createdAt: String(r.created_at),
      value: num(r.value),
      hasDiscrepancy: Boolean(r.has_discrepancy),
      lines: mapReceiptLines(r.lines),
    };
  });
}

function receiptNumber() {
  return `GRN-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

/**
 * Receives goods against a "deliver to outlet" order (called by Procurement's receiving when the order has an
 * outlet). Stock goes onto the outlet's shelf at the price paid; the vendor bill is made as for any order.
 * Foreign-currency orders are refused: outlet stock is valued in the hotel's own currency.
 */
export async function receiveOutletPurchaseOrder(
  service: Svc,
  params: {
    tenantId: string;
    po: { id: string; po_number: string; vendor_id: string; outlet_id: string; currency: string | null; fx_rate: unknown; department: string | null };
    receivedBy: string;
    receivedByName?: string | null;
    notes?: string;
    lines: ProcurementReceiptLineInput[];
  },
): Promise<{ receipt: OutletPoReceipt | null; error: string | null; billNote?: string | null }> {
  const { tenantId, po } = params;
  const fx = num(po.fx_rate) || 1;
  if (fx !== 1) return { receipt: null, error: "Orders delivered to a point of sale must be in the hotel's own currency." };
  const outlet = await loadOutlet(tenantId, po.outlet_id, service);
  if (!outlet) return { receipt: null, error: "The point of sale on this order no longer exists." };

  // Same rule as hotel receiving: check the accounts before any stock moves, so goods never arrive with no bill possible.
  const value = round2(params.lines.reduce((s, l) => s + Math.max(l.qtyReceived - l.qtyRejected, 0) * l.unitCost, 0));
  let accounts: { inventory: string; ap: string } | null = null;
  if (value > 0) {
    const [inventory, ap] = await Promise.all([getAccountIdByCode(service, tenantId, "1400"), getApAccountId(service, tenantId)]);
    const missing = [
      ["Inventory (1400)", inventory],
      ["Accounts Payable (2000)", ap],
    ].filter(([, id]) => !id);
    if (missing.length) return { receipt: null, error: `Missing required accounts: ${missing.map(([label]) => label).join(", ")}.` };
    accounts = { inventory: inventory as string, ap: ap as string };
  }

  const name = params.receivedByName?.trim() || "Procurement";
  const { data, error } = await service.schema("hotel").rpc("outlet_receive_hotel_po", {
    p_tenant: tenantId,
    p_po: po.id,
    p_lines: params.lines.map((l) => ({
      po_line_id: l.purchaseOrderLineId,
      qty_received: l.qtyReceived,
      qty_rejected: l.qtyRejected,
      unit_cost: l.unitCost,
      discrepancy_type: l.discrepancyType,
      quality_passed: l.qualityPassed,
      quality_notes: l.qualityNotes?.trim() || null,
    })),
    p_receipt_number: receiptNumber(),
    p_notes: params.notes?.trim() || null,
    p_actor: params.receivedBy,
    p_actor_name: name,
    p_business_date: await postingDate(service, tenantId),
  });
  if (error || !data) return { receipt: null, error: errorMessage(error?.message) };
  const row = data as Record<string, unknown>;
  const receiptId = String(row.id);
  const number = String(row.receipt_number);
  const booked = num(row.value);

  let billNote: string | null = null;
  if (accounts && booked > 0) {
    const bill = await createVendorBill(service, {
      tenantId,
      vendorId: po.vendor_id,
      purchaseOrderId: po.id,
      department: po.department || outlet.name,
      billReference: number,
      billDate: new Date().toISOString().slice(0, 10),
      currency: po.currency || "NGN",
      fxRate: 1,
      expenseAccountId: accounts.inventory,
      apAccountId: accounts.ap,
      subtotal: booked,
      createdBy: params.receivedBy,
    });
    if (bill.ok) {
      const { data: newBill } = await service.schema("hotel").from("vendor_bills").select("journal_entry_id").eq("id", bill.id).maybeSingle();
      await service.schema("hotel").from("outlet_po_receipts").update({ journal_entry_id: (newBill?.journal_entry_id as string | null) ?? null }).eq("id", receiptId);
      billNote =
        bill.status === "approved"
          ? `Delivered to ${outlet.name}. Vendor bill ${number} auto-created and posted to the ledger.`
          : `Delivered to ${outlet.name}. Vendor bill ${number} auto-created — awaiting approval before it posts.`;
    } else {
      billNote = `Delivered to ${outlet.name}, but the vendor bill could not be auto-created: ${bill.error}`;
    }
  } else {
    billNote = `Delivered to ${outlet.name}.`;
  }

  await writeAuditLog({
    tenantId,
    actorUserId: params.receivedBy,
    action: "po_goods_received",
    entityType: "purchase_order",
    entityId: po.id,
    after: { receipt_number: number, has_discrepancy: Boolean(row.has_discrepancy), outlet: outlet.name },
  });
  if (row.has_discrepancy) {
    await notifyGoodsReceivedDiscrepancy({ tenantId, poNumber: po.po_number, receiptNumber: number, entityId: po.id });
  }
  await bookOutletEventsSoon(service, tenantId, outlet.id, { userId: params.receivedBy, name });

  const [receipt] = await listOutletPoReceipts(service, tenantId, { limit: 1, receiptId });
  return { receipt: receipt ?? null, error: null, billNote };
}
