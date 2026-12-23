import { logFailedApproval, logSharedPinApproval, verifyPersonalApproval } from "@/lib/hms/approvals";
import { attributionOf, setApprover, takeOfflineApproval } from "@/lib/hms/attribution";
import { recordAudit } from "@/lib/hms/audit";
import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentDisplayStatus } from "@/lib/hms/front-desk-board";
import { isAdminLikeRole } from "@/lib/hms/department-access";
import type { WalkInRoomPricingResult } from "@/lib/hms/walk-in-pricing";
import { calendarNightsBetween } from "@/lib/hms/walk-in-pricing";
import { isExtraNightLine, stayTaxRules, type ExtraNightReservation } from "@/lib/hms/folio-extra-nights";
import { computeNigeriaHospitalityTaxes } from "@/lib/hms/nigeria-hospitality-taxes";
import type { HotelPricingSetup } from "@/lib/hms/room-pricing";

export const EARLY_CHECKOUT_ADJUSTMENT_REF = "early_checkout_adjustment";

export type FolioLineKind = "charge" | "payment" | "discount" | "refund" | "transfer";
/** The windows a bill can have: who pays each line. */
export const FOLIO_WINDOWS = ["guest", "company", "agent", "other"] as const;
export type FolioSplitLeg = (typeof FOLIO_WINDOWS)[number];

export type FolioLineRow = {
  id: string;
  tenant_id: string;
  reservation_id: string;
  amount: number;
  method: string;
  status: string;
  kind: FolioLineKind;
  description: string | null;
  department: string | null;
  reference: string | null;
  posted_by: string | null;
  voided_at: string | null;
  currency_code: string;
  fx_rate: number | null;
  original_amount: number | null;
  original_currency: string | null;
  split_leg: FolioSplitLeg;
  related_reservation_id: string | null;
  cash_float_session_id: string | null;
  /** The card machine that took a card payment; empty for cash and for payments from before terminals existed. */
  pos_terminal_id?: string | null;
  pos_terminal_name?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type FolioBalance = {
  charges: number;
  credits: number;
  balance: number;
  displayStatus: PaymentDisplayStatus;
  hasRefundPending: boolean;
};

export type FolioSummary = FolioBalance & {
  lines: FolioLineRow[];
  guestLegBalance: number;
  companyLegBalance: number;
  /** What each window still owes. */
  windowBalances: Record<FolioSplitLeg, number>;
};

function num(v: string | number | null | undefined) {
  if (v == null) return 0;
  return typeof v === "number" ? v : Number(v) || 0;
}

export function mapFolioLineRow(row: Record<string, unknown>): FolioLineRow {
  return {
    id: row.id as string,
    tenant_id: row.tenant_id as string,
    reservation_id: row.reservation_id as string,
    amount: num(row.amount as string | number),
    method: row.method as string,
    status: row.status as string,
    kind: row.kind as FolioLineKind,
    description: (row.description as string | null) ?? null,
    department: (row.department as string | null) ?? null,
    reference: (row.reference as string | null) ?? null,
    posted_by: (row.posted_by as string | null) ?? null,
    voided_at: (row.voided_at as string | null) ?? null,
    currency_code: (row.currency_code as string) ?? "NGN",
    fx_rate: row.fx_rate != null ? num(row.fx_rate as string | number) : null,
    original_amount:
      row.original_amount != null ? num(row.original_amount as string | number) : null,
    original_currency: (row.original_currency as string | null) ?? null,
    split_leg: (row.split_leg as FolioSplitLeg) ?? "guest",
    related_reservation_id: (row.related_reservation_id as string | null) ?? null,
    cash_float_session_id: (row.cash_float_session_id as string | null) ?? null,
    pos_terminal_id: (row.pos_terminal_id as string | null) ?? null,
    pos_terminal_name: (row.pos_terminal_name as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    created_at: row.created_at as string,
  };
}

/** Active lines only. Signed amounts: charges/discounts +, payments/refunds − */
export function computeFolioBalance(
  lines: FolioLineRow[],
  fallback?: {
    settlementMethod?: string;
    preauthAmount?: number | null;
    totalRoomCharges?: number;
    status?: string;
  },
): FolioBalance {
  const active = lines.filter((l) => !l.voided_at);
  const hasRefundPending = active.some(
    (l) => l.status === "refund_pending" || (l.kind === "refund" && l.status !== "posted"),
  );

  let charges = 0;
  let credits = 0;
  for (const l of active) {
    if (l.amount >= 0) charges += l.amount;
    else credits += Math.abs(l.amount);
  }
  // Whole kobo, so 0.10 + 0.20 charged and 0.30 paid is exactly settled.
  const balance = Math.round(active.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;

  let displayStatus: PaymentDisplayStatus;
  if (hasRefundPending) {
    displayStatus = "refund_pending";
  } else if (active.length === 0 && fallback) {
    displayStatus = derivePaymentStatusHeuristic(fallback);
  } else if (balance <= 0 && charges > 0) {
    displayStatus = "paid";
  } else if (credits > 0 && balance > 0) {
    displayStatus = "partial";
  } else if (balance > 0) {
    displayStatus = "unpaid";
  } else if (charges === 0) {
    displayStatus = "unknown";
  } else {
    displayStatus = "paid";
  }

  return { charges, credits, balance, displayStatus, hasRefundPending };
}

function derivePaymentStatusHeuristic(fallback: {
  settlementMethod?: string;
  preauthAmount?: number | null;
  totalRoomCharges?: number;
  status?: string;
}): PaymentDisplayStatus {
  if (fallback.status === "cancelled") return "unknown";
  if (fallback.settlementMethod === "direct_bill") return "partial";
  if (fallback.settlementMethod === "cash" && fallback.status === "checked_in") return "unpaid";
  if (
    (fallback.settlementMethod === "card" ||
      fallback.settlementMethod === "pos" ||
      fallback.settlementMethod === "partial_credit") &&
    fallback.preauthAmount == null
  ) {
    return "unpaid";
  }
  if (fallback.status === "checked_in") return "unpaid";
  return "unknown";
}

export function computeLegBalance(lines: FolioLineRow[], leg: FolioSplitLeg) {
  return lines
    .filter((l) => !l.voided_at && l.split_leg === leg)
    .reduce((sum, l) => sum + l.amount, 0);
}

/**
 * Bulk-reassigns split_leg on a chosen set of existing charges/discounts in one step —
 * previously split_leg could only be set per-line at creation, so "guest pays their part,
 * company is billed separately" required re-entering each charge from scratch to move it.
 * Scoped to charge/discount lines only: a payment's leg records which balance it actually
 * settled, so moving it after the fact would misstate what was paid against what.
 */
export async function reassignFolioLinesSplitLeg(
  supabase: SupabaseClient,
  params: { tenantId: string; reservationId: string; lineIds: string[]; splitLeg: FolioSplitLeg },
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (params.lineIds.length === 0) return { ok: false, error: "Select at least one line to move." };

  const { data, error } = await supabase
    .schema("hotel")
    .from("folio_transactions")
    .update({ split_leg: params.splitLeg })
    .eq("tenant_id", params.tenantId)
    .eq("reservation_id", params.reservationId)
    .in("id", params.lineIds)
    .in("kind", ["charge", "discount"])
    .is("voided_at", null)
    .select("id");

  if (error) return { ok: false, error: error.message };
  return { ok: true, count: (data ?? []).length };
}

export async function fetchFolioLines(
  supabase: SupabaseClient,
  tenantId: string,
  reservationId: string,
): Promise<FolioLineRow[]> {
  const { data } = await supabase
    .schema("hotel")
    .from("folio_transactions")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("reservation_id", reservationId)
    .order("created_at", { ascending: true });
  return (data ?? []).map((r) => mapFolioLineRow(r as Record<string, unknown>));
}

export async function getFolioForReservation(
  supabase: SupabaseClient,
  tenantId: string,
  reservationId: string,
  fallback?: Parameters<typeof computeFolioBalance>[1],
): Promise<FolioSummary> {
  const lines = await fetchFolioLines(supabase, tenantId, reservationId);
  const balance = computeFolioBalance(lines, fallback);
  return {
    ...balance,
    lines,
    guestLegBalance: computeLegBalance(lines, "guest"),
    companyLegBalance: computeLegBalance(lines, "company"),
    windowBalances: Object.fromEntries(
      FOLIO_WINDOWS.map((w) => [w, Math.round(computeLegBalance(lines, w) * 100) / 100]),
    ) as Record<FolioSplitLeg, number>,
  };
}

export function hashManagerPin(pin: string) {
  return createHash("sha256").update(pin.trim()).digest("hex");
}

export async function verifyManagerPin(
  supabase: SupabaseClient,
  tenantId: string,
  pin: string | undefined,
  role: string,
): Promise<boolean> {
  if (isAdminLikeRole(role)) return true;
  // Approved on the device with a PIN while offline, and re-checked when it arrived (offline plan OF-8).
  const offline = takeOfflineApproval(supabase);
  if (offline) {
    if (offline.approver) {
      setApprover(supabase, offline.approver);
      await recordAudit(supabase, { tenantId, action: "approval_granted", entityType: "approval", entityId: offline.approver.userId, approver: offline.approver, after: { offline: true } });
    } else await logSharedPinApproval(supabase, tenantId);
    return true;
  }
  if (!pin?.trim()) return false;
  // A head of department's own PIN names who approved; the hotel's shared PIN still works until each head has one.
  if (await verifyPersonalApproval(supabase, tenantId, pin)) return true;
  const { data } = await supabase
    .schema("hotel")
    .from("tenant_folio_settings")
    .select("manager_pin_hash")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (data?.manager_pin_hash && data.manager_pin_hash === hashManagerPin(pin)) {
    await logSharedPinApproval(supabase, tenantId);
    return true;
  }
  await logFailedApproval(supabase, tenantId);
  return false;
}

export async function getTenantFolioSettings(supabase: SupabaseClient, tenantId: string) {
  const { data } = await supabase
    .schema("hotel")
    .from("tenant_folio_settings")
    .select("allow_checkout_with_balance,large_charge_threshold,manager_pin_hash,discount_limit_percent,invoice_prefix,next_invoice_number,tax_id,default_credit_limit")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  return {
    allowCheckoutWithBalance: data?.allow_checkout_with_balance ?? false,
    largeChargeThreshold: num(data?.large_charge_threshold) || 50000,
    hasManagerPin: Boolean(data?.manager_pin_hash),
    /** Staff can give discounts up to this % of the bill without a manager PIN; 0 means always ask. */
    discountLimitPercent: num(data?.discount_limit_percent),
    invoicePrefix: (data?.invoice_prefix as string | null) || "INV",
    nextInvoiceNumber: num(data?.next_invoice_number) || 1,
    taxId: (data?.tax_id as string | null) ?? "",
    /** How much a guest can owe before the desk is warned, unless the stay has its own limit; null is no limit. */
    defaultCreditLimit: num(data?.default_credit_limit) || null,
  };
}

/**
 * Was previously unreachable from any UI — nothing ever wrote to tenant_folio_settings, so
 * allow_checkout_with_balance/large_charge_threshold could never be changed from their defaults
 * and manager_pin_hash could never be set at all, which meant verifyManagerPin's non-admin path
 * (require a matching PIN) could never actually succeed for any tenant.
 */
export async function updateTenantFolioSettings(
  supabase: SupabaseClient,
  tenantId: string,
  patch: { allowCheckoutWithBalance?: boolean; largeChargeThreshold?: number; managerPin?: string; discountLimitPercent?: number; invoicePrefix?: string; taxId?: string; defaultCreditLimit?: number | null },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const update: Record<string, unknown> = { tenant_id: tenantId, updated_at: new Date().toISOString() };
  if (patch.allowCheckoutWithBalance !== undefined) update.allow_checkout_with_balance = patch.allowCheckoutWithBalance;
  if (patch.largeChargeThreshold !== undefined) update.large_charge_threshold = patch.largeChargeThreshold;
  if (patch.discountLimitPercent !== undefined) update.discount_limit_percent = patch.discountLimitPercent;
  if (patch.invoicePrefix !== undefined) update.invoice_prefix = patch.invoicePrefix.trim().toUpperCase();
  if (patch.taxId !== undefined) update.tax_id = patch.taxId.trim() || null;
  if (patch.defaultCreditLimit !== undefined) update.default_credit_limit = patch.defaultCreditLimit;
  if (patch.managerPin !== undefined && patch.managerPin.trim()) {
    update.manager_pin_hash = hashManagerPin(patch.managerPin);
  }

  const { error } = await supabase.schema("hotel").from("tenant_folio_settings").upsert(update, { onConflict: "tenant_id" });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export type InsertFolioLineInput = {
  tenantId: string;
  reservationId: string;
  kind: FolioLineKind;
  amount: number;
  method: string;
  description: string;
  department?: string;
  postedBy: string;
  reference?: string;
  status?: string;
  splitLeg?: FolioSplitLeg;
  currencyCode?: string;
  fxRate?: number;
  originalAmount?: number;
  originalCurrency?: string;
  relatedReservationId?: string;
  cashFloatSessionId?: string;
  posTerminal?: { id: string; name: string } | null;
  metadata?: Record<string, unknown>;
  /** The business day the line belongs to; left out, the database stamps the current business date. */
  businessDate?: string;
};

export async function insertFolioLine(
  supabase: SupabaseClient,
  input: InsertFolioLineInput,
): Promise<{ line: FolioLineRow | null; error: string | null }> {
  // Payments and discounts take money off the bill; charges and refunds (money handed back) add to it.
  // A transfer keeps the sign it was given: one side moves out (negative), the other in (positive).
  const signedAmount =
    input.kind === "transfer"
      ? input.amount
      : input.kind === "payment" || input.kind === "discount"
        ? -Math.abs(input.amount)
        : Math.abs(input.amount);

  const { data, error } = await supabase
    .schema("hotel")
    .from("folio_transactions")
    .insert({
      tenant_id: input.tenantId,
      reservation_id: input.reservationId,
      kind: input.kind,
      amount: signedAmount,
      method: input.method,
      status: input.status ?? "posted",
      description: input.description,
      department: input.department ?? null,
      posted_by: input.postedBy,
      reference: input.reference ?? null,
      split_leg: input.splitLeg ?? "guest",
      currency_code: input.currencyCode ?? "NGN",
      fx_rate: input.fxRate ?? null,
      original_amount: input.originalAmount ?? null,
      original_currency: input.originalCurrency ?? null,
      related_reservation_id: input.relatedReservationId ?? null,
      cash_float_session_id: input.cashFloatSessionId ?? null,
      pos_terminal_id: input.posTerminal?.id ?? null,
      pos_terminal_name: input.posTerminal?.name ?? null,
      metadata: input.metadata ?? {},
      ...(input.businessDate ? { business_date: input.businessDate } : {}),
    })
    .select("*")
    .single();

  if (error || !data) return { line: null, error: error?.message ?? "Insert failed" };
  return { line: mapFolioLineRow(data as Record<string, unknown>), error: null };
}

/** Posts room + Nigeria-modelled tax / levy folio lines at walk-in check-in. */
export async function postWalkInFolioBundle(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    reservationId: string;
    nights: number;
    postedBy: string;
    currencyCode: string;
    pricing: Pick<WalkInRoomPricingResult, "taxes" | "roomSubtotalAfterDiscount" | "roomDiscountAmount">;
    discountPercent: number;
    discountScope: string;
  },
) {
  const { nights, pricing, discountPercent, discountScope } = params;
  const { taxes, roomSubtotalAfterDiscount, roomDiscountAmount } = pricing;
  // `part` says what each line is, so bills can show room and taxes apart without reading wording.
  const stay = { stayCharge: true, nights };

  const scopeLabel = discountScope.replace(/_/g, " ");
  const roomDescription =
    roomDiscountAmount > 0
      ? `Room (${nights} night${nights === 1 ? "" : "s"}) — after ${discountPercent}% discount (${scopeLabel})`
      : `Room charges (${nights} night${nights === 1 ? "" : "s"})`;

  await insertFolioLine(supabase, {
    tenantId: params.tenantId,
    reservationId: params.reservationId,
    kind: "charge",
    amount: roomSubtotalAfterDiscount,
    method: "system",
    description: roomDescription,
    metadata: { ...stay, part: "room", discountPercent, discountScope, discountAmount: roomDiscountAmount },
    department: "rooms",
    postedBy: params.postedBy,
    currencyCode: params.currencyCode,
  });

  if (taxes.serviceChargeAmount > 0) {
    await insertFolioLine(supabase, {
      tenantId: params.tenantId,
      reservationId: params.reservationId,
      kind: "charge",
      amount: taxes.serviceChargeAmount,
      method: "system",
      description: `Service charge (${taxes.serviceChargeRatePercent}% of room)`,
      metadata: { ...stay, part: "service_charge" },
      department: "rooms",
      postedBy: params.postedBy,
      currencyCode: params.currencyCode,
    });
  }

  if (taxes.stateLevyAmount > 0) {
    await insertFolioLine(supabase, {
      tenantId: params.tenantId,
      reservationId: params.reservationId,
      kind: "charge",
      amount: taxes.stateLevyAmount,
      method: "system",
      description: `State / local levy (${taxes.stateLevyRatePercent}% of room)`,
      metadata: { ...stay, part: "state_levy" },
      department: "rooms",
      postedBy: params.postedBy,
      currencyCode: params.currencyCode,
    });
  }

  if (taxes.vatAmount > 0) {
    await insertFolioLine(supabase, {
      tenantId: params.tenantId,
      reservationId: params.reservationId,
      kind: "charge",
      amount: taxes.vatAmount,
      method: "system",
      description: `VAT (${taxes.vatRatePercent}%)`,
      metadata: { ...stay, part: "vat" },
      department: "rooms",
      postedBy: params.postedBy,
      currencyCode: params.currencyCode,
    });
  }

  if (taxes.stampLevyAmount > 0) {
    await insertFolioLine(supabase, {
      tenantId: params.tenantId,
      reservationId: params.reservationId,
      kind: "charge",
      amount: taxes.stampLevyAmount,
      method: "system",
      description: "Stamp / processing levy",
      metadata: { ...stay, part: "stamp_levy" },
      department: "rooms",
      postedBy: params.postedBy,
      currencyCode: params.currencyCode,
    });
  }
}

/**
 * Posts a booked stay's room charge and its taxes when the guest arrives (the Arrivals
 * check-in). Uses the price and discount saved when the booking was made, and the service
 * charge, levy and VAT rules the stay was priced with, so it bills the same as a walk-in.
 */
export async function postBookedStayCharges(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    reservationId: string;
    reservation: Pick<ExtraNightReservation, "pricing_snapshot" | "tax_exempt" | "vat_applicable"> & {
      nights: number;
      total_room_charges: number | string | null;
    };
    pricing: HotelPricingSetup;
    postedBy: string;
  },
) {
  const { reservation, pricing } = params;
  const snap = (reservation.pricing_snapshot ?? {}) as {
    discountPercent?: number;
    discountScope?: string;
    roomDiscountAmount?: number;
  };
  const roomSubtotalAfterDiscount = Number(reservation.total_room_charges) || 0;
  const rules = stayTaxRules(reservation, pricing);
  const taxes = computeNigeriaHospitalityTaxes({
    roomTaxableBase: roomSubtotalAfterDiscount,
    serviceChargeRatePercent: rules.serviceChargeRatePercent,
    stateLevyRatePercent: rules.stateLevyRatePercent,
    exemptions: rules.exemptions,
  });
  return postWalkInFolioBundle(supabase, {
    tenantId: params.tenantId,
    reservationId: params.reservationId,
    nights: Math.max(1, reservation.nights),
    postedBy: params.postedBy,
    currencyCode: pricing.currency,
    pricing: { taxes, roomSubtotalAfterDiscount, roomDiscountAmount: Number(snap.roomDiscountAmount) || 0 },
    discountPercent: Number(snap.discountPercent) || 0,
    discountScope: snap.discountScope ?? "none",
  });
}

/** Calendar nights from check-in date through checkout date (minimum 1). */
export function computeStayedNights(checkedInAt: string, checkoutAt: Date): number {
  const from = checkedInAt.slice(0, 10);
  const to = checkoutAt.toISOString().slice(0, 10);
  return calendarNightsBetween(from, to);
}

const STAY_TAX_WORDING: [string, RegExp][] = [
  ["service_charge", /^Service charge/i],
  ["state_levy", /^State \/ local levy/i],
  ["vat", /^VAT/i],
  ["stamp_levy", /^Stamp/i],
];

// "Room charges (2 nights)", "Room (3 nights) — after 10% discount", and the seed data's "Room charges — 2 nights".
const LEGACY_ROOM_STAY = /^Room( charges)?\s*(\(|—|-)\s*\d+ nights?/i;

/**
 * A line posted at check-in for the booked stay (the room or a tax on it), as opposed to a charge
 * added to the rooms department later, such as a late check-out fee. Newer lines say so in their
 * metadata; older ones are read from their wording.
 */
export function isBookedStayLine(l: Pick<FolioLineRow, "kind" | "department" | "method" | "metadata" | "reference" | "description">) {
  if (l.kind !== "charge" || l.department !== "rooms" || l.method !== "system" || isExtraNightLine(l)) return false;
  if (l.metadata?.stayCharge === true) return true;
  const d = l.description ?? "";
  return LEGACY_ROOM_STAY.test(d) || STAY_TAX_WORDING.some(([, re]) => re.test(d));
}

/** What a room-stay line is: "room", or the tax it is. Older lines are read from their wording. */
export function stayLinePart(line: Pick<FolioLineRow, "metadata" | "reference" | "description">): string {
  if (typeof line.metadata?.part === "string") return line.metadata.part;
  const ref = line.reference ?? "";
  if (ref.startsWith("extra_night:") || ref.startsWith("discount:")) return ref.slice(ref.lastIndexOf(":") + 1);
  return STAY_TAX_WORDING.find(([, re]) => re.test(line.description ?? ""))?.[0] ?? "room";
}

/**
 * The credit for unused booked nights if the guest left at `checkoutAt`, without posting it.
 * Only counts system-posted room-stay charges (room + bundled taxes at check-in), never extra
 * nights. `alreadyCredited` is true once the credit is on the folio.
 */
export function computeEarlyCheckoutCredit(
  lines: FolioLineRow[],
  params: { bookedNights: number; checkedInAt: string; checkoutAt: Date },
) {
  const bookedNights = Math.max(1, params.bookedNights);
  const actualNights = computeStayedNights(params.checkedInAt, params.checkoutAt);
  const unusedNights = Math.max(0, bookedNights - actualNights);
  const active = lines.filter((l) => !l.voided_at);
  const alreadyCredited = active.some((l) => l.reference === EARLY_CHECKOUT_ADJUSTMENT_REF);

  // The booked stay as charged, less any room discounts (and the taxes they took off), so a
  // discount isn't given twice: once on every night, then again on the nights credited back.
  const stayCharges = active.filter(
    (l) =>
      isBookedStayLine(l) ||
      // Not a whole-bill discount's VAT and levy lines: that discount is a set amount off the bill.
      (l.department === "rooms" && l.kind === "discount" && (l.reference ?? "").startsWith("discount:") && l.metadata?.target !== "bill"),
  );
  let creditAmount = 0;
  // The credit split by what it comes off (room, service charge, levy, VAT), so the tax on the
  // bill stays right. Rounding is settled on the room part.
  const parts: { part: string; amount: number }[] = [];
  // How much room discount the credited nights carried. The credit is that much smaller than the nights' full price.
  let roomDiscountUndone = 0;
  if (unusedNights > 0 && !alreadyCredited && stayCharges.length > 0) {
    const currentStayTotal = stayCharges.reduce((s, l) => s + l.amount, 0);
    const targetTotal = Math.round(currentStayTotal * (actualNights / bookedNights) * 100) / 100;
    creditAmount = Math.round((currentStayTotal - targetTotal) * 100) / 100;
    if (creditAmount < 0.01) creditAmount = 0;
    if (creditAmount > 0) {
      const byPart = new Map<string, number>();
      for (const l of stayCharges) byPart.set(stayLinePart(l), (byPart.get(stayLinePart(l)) ?? 0) + l.amount);
      const roomDiscount = stayCharges.reduce((s, l) => (l.kind === "discount" && stayLinePart(l) === "room" ? s + Math.abs(l.amount) : s), 0);
      roomDiscountUndone = Math.round(roomDiscount * (unusedNights / bookedNights) * 100) / 100;
      let allotted = 0;
      for (const [part, total] of byPart) {
        if (part === "room") continue;
        const amount = Math.round(total * (unusedNights / bookedNights) * 100) / 100;
        if (amount > 0) {
          parts.push({ part, amount });
          allotted += amount;
        }
      }
      parts.unshift({ part: "room", amount: Math.round((creditAmount - allotted) * 100) / 100 });
    }
  }
  return { bookedNights, actualNights, unusedNights, creditAmount, alreadyCredited, parts, roomDiscountUndone };
}

/**
 * Credits unused booked nights when a guest checks out before their scheduled departure.
 * Only adjusts system-posted room-stay charges (room + bundled taxes at check-in).
 */
export async function adjustFolioForEarlyCheckout(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    reservationId: string;
    bookedNights: number;
    checkedInAt: string;
    checkoutAt: Date;
    postedBy: string;
    currencyCode?: string;
  },
): Promise<{ adjusted: boolean; unusedNights: number; creditAmount: number; actualNights: number }> {
  const lines = await fetchFolioLines(supabase, params.tenantId, params.reservationId);
  const { bookedNights, actualNights, unusedNights, creditAmount, parts, roomDiscountUndone } = computeEarlyCheckoutCredit(lines, params);

  if (creditAmount <= 0) {
    return { adjusted: false, unusedNights, creditAmount: 0, actualNights };
  }

  const nightsText = `${unusedNights} unused night${unusedNights === 1 ? "" : "s"}`;
  const PART_WORDING: Record<string, string> = {
    service_charge: `Service charge on the ${nightsText} credited`,
    state_levy: `State / local levy on the ${nightsText} credited`,
    vat: `VAT on the ${nightsText} credited`,
    stamp_levy: `Stamp levy on the ${nightsText} credited`,
  };
  const now = Date.now();
  // One insert, so the credit is posted whole or not at all.
  const { error } = await supabase
    .schema("hotel")
    .from("folio_transactions")
    .insert(
      parts.map((p, i) => ({
        created_at: new Date(now + i).toISOString(),
        tenant_id: params.tenantId,
        reservation_id: params.reservationId,
        kind: "discount",
        amount: -Math.abs(p.amount),
        method: "system",
        status: "posted",
        description: p.part === "room" ? `Early check-out: ${nightsText} credited` : (PART_WORDING[p.part] ?? `${p.part} credited`),
        department: "rooms",
        posted_by: params.postedBy,
        reference: EARLY_CHECKOUT_ADJUSTMENT_REF,
        split_leg: "guest",
        currency_code: params.currencyCode ?? "NGN",
        metadata: { part: p.part, bookedNights, actualNights, unusedNights, ...(p.part === "room" && roomDiscountUndone > 0 ? { roomDiscountUndone } : {}) },
      })),
    );

  if (error) {
    return { adjusted: false, unusedNights, creditAmount: 0, actualNights };
  }

  return { adjusted: true, unusedNights, creditAmount, actualNights };
}

/**
 * The open cash float. Each person has their own: with a signed-in person behind the client it is
 * theirs (their float, their close), otherwise (cron, older callers) the newest open one in the hotel.
 */
export async function getActiveCashFloatSession(supabase: SupabaseClient, tenantId: string, openedBy?: string | null) {
  const person = openedBy ?? attributionOf(supabase)?.actor.userId ?? null;
  let query = supabase
    .schema("hotel")
    .from("cash_float_sessions")
    .select("*")
    .eq("tenant_id", tenantId)
    .is("closed_at", null);
  if (person) query = query.eq("opened_by", person);
  const { data } = await query.order("opened_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

export async function openCashFloatSession(
  supabase: SupabaseClient,
  params: { tenantId: string; openedBy: string; openingBalance: number },
) {
  const { data, error } = await supabase
    .schema("hotel")
    .from("cash_float_sessions")
    .insert({
      tenant_id: params.tenantId,
      opened_by: params.openedBy,
      opening_balance: params.openingBalance,
    })
    .select("*")
    .single();
  if (error) return { session: null as Record<string, unknown> | null, error: error.message };
  return { session: data as Record<string, unknown>, error: null as string | null };
}

/** Returns the active session, opening one with zero opening balance if the shift has none yet. */
export async function ensureActiveCashFloatSession(
  supabase: SupabaseClient,
  tenantId: string,
  openedBy: string,
) {
  const existing = await getActiveCashFloatSession(supabase, tenantId, openedBy);
  if (existing) return { session: existing, created: false };
  const { session, error } = await openCashFloatSession(supabase, {
    tenantId,
    openedBy,
    openingBalance: 0,
  });
  if (!session) return { session: null, created: false, error: error ?? "Could not open cash float." };
  return { session, created: true, error: null };
}
