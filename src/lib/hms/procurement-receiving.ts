import type { SupabaseClient } from "@supabase/supabase-js";
import { postStockMovement, resolveInventoryItemDisplay } from "@/lib/hms/inventory-stock";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { notifyGoodsReceivedDiscrepancy } from "@/lib/hms/notification-rules";
import { listPurchaseOrders } from "@/lib/hms/procurement-orders";
import type { PurchaseOrderStatus, ProcurementReceiptLineInput, DiscrepancyType } from "@/lib/hms/procurement-types";
import { getAccountIdByCode } from "@/lib/hms/chart-of-accounts";
import { createVendorBill, getApAccountId } from "@/lib/hms/vendor-bills";
import { receiveOutletPurchaseOrder, type OutletPoReceipt } from "@/lib/hms/outlet-hotel-purchasing";

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}

function receiptNumber() {
  return `GRN-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export type ProcurementReceiptLine = {
  id: string;
  receiptId: string;
  purchaseOrderLineId: string | null;
  itemId: string;
  itemName: string;
  itemSku: string;
  unitOfMeasure: string;
  qtyReceived: number;
  qtyRejected: number;
  qtyAccepted: number;
  unitCost: number;
  discrepancyType: DiscrepancyType;
  qualityPassed: boolean;
  qualityNotes: string | null;
};

export type ProcurementReceipt = {
  id: string;
  receiptNumber: string;
  locationId: string;
  locationName: string;
  vendorId: string | null;
  vendorName: string | null;
  purchaseOrderId: string | null;
  poNumber: string | null;
  receivedBy: string;
  notes: string | null;
  createdAt: string;
  lines: ProcurementReceiptLine[];
  hasDiscrepancy: boolean;
};

/** Purchase orders that have been sent to the vendor and are due (or partially due) for delivery, with lines for the receiving form. */
export async function listPurchaseOrdersAwaitingReceipt(supabase: SupabaseClient, tenantId: string) {
  return listPurchaseOrders(supabase, tenantId, { status: ["ordered", "partially_received"], limit: 200 });
}

async function mapReceiptsWithLines(
  supabase: SupabaseClient,
  tenantId: string,
  receiptRows: Record<string, unknown>[],
): Promise<ProcurementReceipt[]> {
  if (!receiptRows.length) return [];
  const receiptIds = receiptRows.map((r) => r.id as string);
  const locationIds = [...new Set(receiptRows.map((r) => r.location_id as string))];
  const vendorIds = [...new Set(receiptRows.map((r) => r.vendor_id as string).filter(Boolean))];
  const poIds = [...new Set(receiptRows.map((r) => r.purchase_order_id as string).filter(Boolean))];

  const [{ data: lines }, { data: locations }, { data: vendors }, { data: pos }] = await Promise.all([
    supabase.schema("hotel").from("inventory_receipt_lines").select("*").in("receipt_id", receiptIds),
    supabase.schema("hotel").from("inventory_locations").select("id,name").eq("tenant_id", tenantId).in("id", locationIds),
    vendorIds.length ? supabase.schema("hotel").from("vendors").select("id,name").in("id", vendorIds) : Promise.resolve({ data: [] }),
    poIds.length ? supabase.schema("hotel").from("purchase_orders").select("id,po_number").in("id", poIds) : Promise.resolve({ data: [] }),
  ]);

  const itemIds = [...new Set((lines ?? []).map((l) => l.item_id as string))];
  const itemDetails = await resolveInventoryItemDisplay(supabase, tenantId, itemIds);
  const locationNameById = new Map((locations ?? []).map((l) => [l.id as string, l.name as string]));
  const vendorNameById = new Map((vendors ?? []).map((v) => [v.id as string, v.name as string]));
  const poNumberById = new Map((pos ?? []).map((p) => [p.id as string, p.po_number as string]));

  const linesByReceipt = new Map<string, ProcurementReceiptLine[]>();
  for (const l of lines ?? []) {
    const item = itemDetails.get(l.item_id as string);
    const qtyReceived = num(l.qty_received);
    const qtyRejected = num(l.qty_rejected);
    const list = linesByReceipt.get(l.receipt_id as string) ?? [];
    list.push({
      id: l.id as string,
      receiptId: l.receipt_id as string,
      purchaseOrderLineId: (l.purchase_order_line_id as string) ?? null,
      itemId: l.item_id as string,
      itemName: item?.name ?? "Unknown item",
      itemSku: item?.sku ?? "",
      unitOfMeasure: item?.unit_of_measure ?? "—",
      qtyReceived,
      qtyRejected,
      qtyAccepted: Math.max(qtyReceived - qtyRejected, 0),
      unitCost: num(l.unit_cost),
      discrepancyType: (l.discrepancy_type as DiscrepancyType) ?? "none",
      qualityPassed: l.quality_passed !== false,
      qualityNotes: (l.quality_notes as string) ?? null,
    });
    linesByReceipt.set(l.receipt_id as string, list);
  }

  return receiptRows.map((r) => {
    const receiptLines = linesByReceipt.get(r.id as string) ?? [];
    return {
      id: r.id as string,
      receiptNumber: r.receipt_number as string,
      locationId: r.location_id as string,
      locationName: locationNameById.get(r.location_id as string) ?? "Store",
      vendorId: (r.vendor_id as string) ?? null,
      vendorName: r.vendor_id ? vendorNameById.get(r.vendor_id as string) ?? null : null,
      purchaseOrderId: (r.purchase_order_id as string) ?? null,
      poNumber: r.purchase_order_id ? poNumberById.get(r.purchase_order_id as string) ?? null : null,
      receivedBy: r.received_by as string,
      notes: (r.notes as string) ?? null,
      createdAt: r.created_at as string,
      lines: receiptLines,
      hasDiscrepancy: receiptLines.some((l) => l.discrepancyType !== "none" || !l.qualityPassed),
    };
  });
}

/** A receipt of a "deliver to outlet" order in the shape of the receiving list (the outlet shows as the store). */
export function outletReceiptAsProcurement(r: OutletPoReceipt): ProcurementReceipt {
  return {
    id: r.id,
    receiptNumber: r.receiptNumber,
    locationId: r.outletId,
    locationName: r.outletName,
    vendorId: r.vendorId,
    vendorName: r.vendorName,
    purchaseOrderId: r.poId,
    poNumber: r.poNumber,
    receivedBy: r.receivedBy,
    notes: r.notes,
    createdAt: r.createdAt,
    hasDiscrepancy: r.hasDiscrepancy,
    lines: r.lines.map((l, i) => ({
      id: `${r.id}-${i}`,
      receiptId: r.id,
      purchaseOrderLineId: l.poLineId,
      itemId: l.productId,
      itemName: l.description,
      itemSku: "",
      unitOfMeasure: "—",
      qtyReceived: l.qtyReceived,
      qtyRejected: l.qtyRejected,
      qtyAccepted: l.qtyAccepted,
      unitCost: l.unitCost,
      discrepancyType: l.discrepancyType,
      qualityPassed: l.qualityPassed,
      qualityNotes: l.qualityNotes,
    })),
  };
}

export async function listProcurementReceipts(supabase: SupabaseClient, tenantId: string, opts?: { limit?: number }) {
  const { data } = await supabase
    .schema("hotel")
    .from("inventory_receipts")
    .select("*")
    .eq("tenant_id", tenantId)
    .not("purchase_order_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(opts?.limit ?? 100);
  return mapReceiptsWithLines(supabase, tenantId, (data ?? []) as Record<string, unknown>[]);
}

async function refreshPurchaseOrderStatus(supabase: SupabaseClient, tenantId: string, poId: string) {
  const { data: lines } = await supabase.schema("hotel").from("purchase_order_lines").select("quantity,quantity_received").eq("po_id", poId);
  const allLines = lines ?? [];
  if (!allLines.length) return;

  const fullyReceived = allLines.every((l) => num(l.quantity_received) >= num(l.quantity));
  const anyReceived = allLines.some((l) => num(l.quantity_received) > 0);
  const nextStatus: PurchaseOrderStatus = fullyReceived ? "received" : anyReceived ? "partially_received" : "ordered";

  await supabase
    .schema("hotel")
    .from("purchase_orders")
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq("id", poId)
    .eq("tenant_id", tenantId)
    .in("status", ["ordered", "partially_received"]);
}

/**
 * Records a Goods Receiving Note against a purchase order: creates the
 * receipt + lines (reusing hotel.inventory_receipts, extended with vendor/PO
 * linkage and QC outcome), posts accepted quantities to the Inventory stock
 * ledger, and leaves rejected/failed quantities out of stock entirely.
 */
export async function receiveAgainstPurchaseOrder(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    poId: string;
    /** Not needed for a "deliver to outlet" order. */
    locationId: string;
    receivedBy: string;
    receivedByName?: string | null;
    /** The hotel's own currency, which stock is valued in. */
    baseCurrency: string;
    notes?: string;
    lines: ProcurementReceiptLineInput[];
  },
): Promise<{ receipt: ProcurementReceipt | null; error: string | null; billNote?: string | null }> {
  if (!params.lines.length) return { receipt: null, error: "Add at least one item received." };
  const round2 = (n: number) => Math.round(n * 100) / 100;

  // A line that fails its quality checklist can't silently post to stock in full — the
  // receiver must account for the failure as a rejected quantity. Without this, qtyAccepted
  // (qtyReceived - qtyRejected) ignores qualityPassed entirely, so leaving qtyRejected at 0
  // let a fully-failed line into stock with only a notification firing.
  const failedWithNoRejection = params.lines.find((l) => !l.qualityPassed && l.qtyRejected <= 0);
  if (failedWithNoRejection) {
    return {
      receipt: null,
      error:
        "One or more lines failed the quality check but show zero rejected quantity — enter the quantity being rejected before submitting.",
    };
  }

  // "*" rather than a column list: outlet_id only exists once the outlet hotel-purchasing update has run.
  const { data: po } = await supabase
    .schema("hotel")
    .from("purchase_orders")
    .select("*")
    .eq("id", params.poId)
    .eq("tenant_id", params.tenantId)
    .maybeSingle();
  if (!po) return { receipt: null, error: "Purchase order not found." };
  if (!["ordered", "partially_received"].includes(po.status as string)) {
    return { receipt: null, error: "Purchase order must be marked as ordered before receiving goods." };
  }

  // "Deliver to outlet": the goods go straight onto that point of sale's shelf, never into a hotel store.
  if (po.outlet_id) {
    const r = await receiveOutletPurchaseOrder(supabase, {
      tenantId: params.tenantId,
      po: {
        id: po.id as string,
        po_number: po.po_number as string,
        vendor_id: po.vendor_id as string,
        outlet_id: po.outlet_id as string,
        currency: (po.currency as string) ?? null,
        fx_rate: po.fx_rate,
        department: (po.department as string) ?? null,
      },
      receivedBy: params.receivedBy,
      receivedByName: params.receivedByName,
      notes: params.notes,
      lines: params.lines,
    });
    return { receipt: r.receipt ? outletReceiptAsProcurement(r.receipt) : null, error: r.error, billNote: r.billNote };
  }
  if (!params.locationId) return { receipt: null, error: "Choose the store receiving the goods." };

  // Computable purely from the request, before any write — lets the missing-required-accounts
  // check below run (and potentially fail the whole call) before stock actually moves, so a
  // misconfigured chart of accounts never leaves goods received with no ledger trail possible.
  const totalAcceptedValue = params.lines.reduce((sum, l) => sum + Math.max(l.qtyReceived - l.qtyRejected, 0) * l.unitCost, 0);
  // "1 of the order's currency = fx_rate of the hotel's own". Stock is always valued in the hotel's own currency,
  // so every cost from the order is converted before it reaches the store.
  const poFxRate = num(po.fx_rate) || 1;
  const poCurrency = (po.currency as string) || params.baseCurrency;
  const rateMissing = poCurrency !== params.baseCurrency && poFxRate === 1;
  const stockCost = (unitCost: number) => round2(unitCost * poFxRate);
  let billAccounts: { inventoryAccountId: string; apAccountId: string } | null = null;
  let billSkipReason: string | null = null;
  if (totalAcceptedValue > 0) {
    if (rateMissing) {
      // An order raised in another currency with no exchange rate: the goods are here, so they are counted in, but
      // what they cost in the hotel's currency is unknown. The item keeps its cost and no bill is guessed.
      billSkipReason = `This order is in ${poCurrency} with no exchange rate, so the item costs were left as they were. Create the vendor bill in Accounts with the right rate.`;
    } else {
      const [inventoryAccountId, apAccountId] = await Promise.all([
        getAccountIdByCode(supabase, params.tenantId, "1400"),
        getApAccountId(supabase, params.tenantId),
      ]);
      const missing = [
        ["Inventory (1400)", inventoryAccountId],
        ["Accounts Payable (2000)", apAccountId],
      ].filter(([, id]) => !id);
      if (missing.length > 0) {
        return { receipt: null, error: `Missing required accounts: ${missing.map(([label]) => label).join(", ")}.` };
      }
      billAccounts = { inventoryAccountId: inventoryAccountId as string, apAccountId: apAccountId as string };
    }
  }

  const { data: vendor } = await supabase.schema("hotel").from("vendors").select("name").eq("id", po.vendor_id).maybeSingle();

  const { data: receipt, error } = await supabase
    .schema("hotel")
    .from("inventory_receipts")
    .insert({
      tenant_id: params.tenantId,
      receipt_number: receiptNumber(),
      location_id: params.locationId,
      vendor_id: po.vendor_id,
      purchase_order_id: params.poId,
      supplier_name: (vendor?.name as string) ?? null,
      procurement_reference: po.po_number as string,
      received_by: params.receivedBy,
      notes: params.notes?.trim() || null,
    })
    .select("*")
    .single();
  if (error || !receipt) return { receipt: null, error: error?.message ?? "Could not create receiving note." };

  const { error: linesError } = await supabase.schema("hotel").from("inventory_receipt_lines").insert(
    params.lines.map((l) => ({
      tenant_id: params.tenantId,
      receipt_id: receipt.id,
      purchase_order_line_id: l.purchaseOrderLineId,
      item_id: l.itemId,
      qty_received: l.qtyReceived,
      unit_cost: rateMissing ? 0 : stockCost(l.unitCost),
      qty_rejected: l.qtyRejected,
      discrepancy_type: l.discrepancyType,
      quality_passed: l.qualityPassed,
      quality_notes: l.qualityNotes?.trim() || null,
    })),
  );
  if (linesError) return { receipt: null, error: linesError.message };

  let anyDiscrepancy = false;
  for (const line of params.lines) {
    const qtyAccepted = Math.max(line.qtyReceived - line.qtyRejected, 0);
    if (line.discrepancyType !== "none" || !line.qualityPassed) anyDiscrepancy = true;

    if (qtyAccepted > 0) {
      const result = await postStockMovement(supabase, {
        tenantId: params.tenantId,
        itemId: line.itemId,
        locationId: params.locationId,
        movementType: "receipt",
        qty: qtyAccepted,
        unitCost: rateMissing ? undefined : stockCost(line.unitCost),
        referenceType: "purchase_order",
        referenceId: params.poId,
        performedBy: params.receivedBy,
      });
      if (result.error) return { receipt: null, error: `${line.itemId}: ${result.error}` };

      if (line.unitCost > 0 && !rateMissing) {
        await supabase
          .schema("hotel")
          .from("inventory_items")
          .update({ unit_cost: stockCost(line.unitCost), updated_at: new Date().toISOString() })
          .eq("id", line.itemId)
          .eq("tenant_id", params.tenantId);
      }
    }

    if (line.purchaseOrderLineId) {
      const { data: poLine } = await supabase
        .schema("hotel")
        .from("purchase_order_lines")
        .select("quantity_received")
        .eq("id", line.purchaseOrderLineId)
        .maybeSingle();
      await supabase
        .schema("hotel")
        .from("purchase_order_lines")
        .update({ quantity_received: num(poLine?.quantity_received) + qtyAccepted })
        .eq("id", line.purchaseOrderLineId);
    }
  }

  await refreshPurchaseOrderStatus(supabase, params.tenantId, params.poId);

  let billNote: string | null = null;
  if (billSkipReason) {
    billNote = billSkipReason;
  } else if (billAccounts) {
    const billCreated = await createVendorBill(supabase, {
      tenantId: params.tenantId,
      vendorId: po.vendor_id as string,
      purchaseOrderId: params.poId,
      department: (po.department as string) || "Procurement",
      billReference: receipt.receipt_number as string,
      billDate: new Date().toISOString().slice(0, 10),
      currency: (po.currency as string) || "NGN",
      fxRate: poFxRate,
      expenseAccountId: billAccounts.inventoryAccountId,
      apAccountId: billAccounts.apAccountId,
      subtotal: totalAcceptedValue,
      createdBy: params.receivedBy,
    });
    if (billCreated.ok) {
      const { data: newBill } = await supabase
        .schema("hotel")
        .from("vendor_bills")
        .select("journal_entry_id")
        .eq("id", billCreated.id)
        .maybeSingle();
      await supabase
        .schema("hotel")
        .from("inventory_receipts")
        .update({ journal_entry_id: (newBill?.journal_entry_id as string | null) ?? null })
        .eq("id", receipt.id);
      billNote =
        billCreated.status === "approved"
          ? `Vendor bill ${receipt.receipt_number} auto-created and posted to the ledger.`
          : `Vendor bill ${receipt.receipt_number} auto-created — awaiting approval before it posts.`;
    } else {
      // Stock has already moved (the physical event is real and recorded) — a downstream
      // billing hiccup shouldn't erase that. Surfaced to the caller instead of thrown so
      // receiving still succeeds; the receipt's journal_entry_id simply stays null.
      billNote = `Goods received, but the vendor bill could not be auto-created: ${billCreated.error}`;
    }
  }

  await writeAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.receivedBy,
    action: "po_goods_received",
    entityType: "purchase_order",
    entityId: params.poId,
    after: { receipt_number: receipt.receipt_number, has_discrepancy: anyDiscrepancy },
  });

  if (anyDiscrepancy) {
    await notifyGoodsReceivedDiscrepancy({
      tenantId: params.tenantId,
      poNumber: po.po_number as string,
      receiptNumber: receipt.receipt_number as string,
      entityId: params.poId,
    });
  }

  const [full] = await mapReceiptsWithLines(supabase, params.tenantId, [receipt as Record<string, unknown>]);
  return { receipt: full ?? null, error: null, billNote };
}
