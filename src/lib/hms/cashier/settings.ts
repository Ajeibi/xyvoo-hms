import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * The Cashier department's settings for a hotel: float, tolerance, notes and coins, payment methods,
 * cash drops, receipt wording and whether closing a shift needs a second person. Until the Cashier
 * migration has run (or nothing is saved) every hotel gets the defaults below.
 */

export type CashierMethod = "cash" | "pos" | "transfer";
export const CASHIER_METHODS: CashierMethod[] = ["cash", "pos", "transfer"];
export const CASHIER_METHOD_LABEL: Record<CashierMethod, string> = { cash: "Cash", pos: "Card machine", transfer: "Bank transfer" };

export type CashierSettings = {
  defaultOpeningFloat: number;
  varianceTolerance: number;
  denominations: number[];
  paymentMethods: Record<CashierMethod, boolean>;
  dropRequired: boolean;
  dropLimit: number | null;
  receiptPrefix: string;
  receiptFooter: string;
  closeNeedsSecondApprover: boolean;
  /** True once a manager has saved the settings at least once. */
  configured: boolean;
};

/** Notes and coins in circulation for the hotel's currency, largest first. */
const DENOMINATIONS: Record<string, number[]> = {
  NGN: [1000, 500, 200, 100, 50, 20, 10, 5],
  GHS: [200, 100, 50, 20, 10, 5, 2, 1],
  KES: [1000, 500, 200, 100, 50, 20, 10, 5, 1],
  ZAR: [200, 100, 50, 20, 10, 5, 2, 1],
  USD: [100, 50, 20, 10, 5, 2, 1],
  EUR: [500, 200, 100, 50, 20, 10, 5, 2, 1],
  GBP: [50, 20, 10, 5, 2, 1],
};
const FALLBACK_DENOMINATIONS = [1000, 500, 100, 50, 20, 10, 5, 1];

export function defaultDenominations(currency: string): number[] {
  return [...(DENOMINATIONS[currency.toUpperCase()] ?? FALLBACK_DENOMINATIONS)];
}

export function defaultCashierSettings(currency: string): CashierSettings {
  return {
    defaultOpeningFloat: 0,
    varianceTolerance: 0,
    denominations: defaultDenominations(currency),
    paymentMethods: { cash: true, pos: true, transfer: true },
    dropRequired: false,
    dropLimit: null,
    receiptPrefix: "RC",
    receiptFooter: "Thank you for staying with us.",
    closeNeedsSecondApprover: false,
    configured: false,
  };
}

const money = (v: unknown, fallback = 0) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : fallback;
};

/** Cleans whatever was stored or sent: a list of positive, distinct amounts, largest first. */
export function normalizeDenominations(input: unknown, currency: string): number[] {
  if (!Array.isArray(input)) return defaultDenominations(currency);
  const set = new Set<number>();
  for (const v of input) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0 && n <= 1_000_000) set.add(Math.round(n * 100) / 100);
  }
  const list = [...set].sort((a, b) => b - a);
  return list.length ? list : defaultDenominations(currency);
}

export function normalizeCashierSettings(row: Record<string, unknown> | null | undefined, currency: string): CashierSettings {
  const d = defaultCashierSettings(currency);
  if (!row) return d;
  const methods = (row.payment_methods ?? {}) as Partial<Record<CashierMethod, unknown>>;
  const prefix = typeof row.receipt_prefix === "string" ? row.receipt_prefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) : "";
  return {
    defaultOpeningFloat: money(row.default_opening_float, d.defaultOpeningFloat),
    varianceTolerance: money(row.variance_tolerance, d.varianceTolerance),
    denominations: normalizeDenominations(row.denominations, currency),
    paymentMethods: {
      cash: methods.cash !== false,
      pos: methods.pos !== false,
      transfer: methods.transfer !== false,
    },
    dropRequired: row.drop_required === true,
    dropLimit: row.drop_limit != null && money(row.drop_limit, 0) > 0 ? money(row.drop_limit) : null,
    receiptPrefix: prefix || d.receiptPrefix,
    receiptFooter: typeof row.receipt_footer === "string" ? row.receipt_footer.trim().slice(0, 300) : d.receiptFooter,
    closeNeedsSecondApprover: row.close_needs_second_approver === true,
    configured: Boolean(row.configured_at),
  };
}

export async function loadCashierSettings(service: SupabaseClient, tenantId: string, currency: string): Promise<CashierSettings> {
  const { data, error } = await service.schema("hotel").from("cashier_settings").select("*").eq("tenant_id", tenantId).maybeSingle();
  if (error) return defaultCashierSettings(currency);
  return normalizeCashierSettings(data as Record<string, unknown> | null, currency);
}

export async function saveCashierSettings(
  service: SupabaseClient,
  tenantId: string,
  userId: string,
  input: Omit<CashierSettings, "configured">,
  currency: string,
): Promise<{ ok: true; settings: CashierSettings } | { ok: false; error: string }> {
  const settings = normalizeCashierSettings(
    {
      default_opening_float: input.defaultOpeningFloat,
      variance_tolerance: input.varianceTolerance,
      denominations: input.denominations,
      payment_methods: input.paymentMethods,
      drop_required: input.dropRequired,
      drop_limit: input.dropLimit,
      receipt_prefix: input.receiptPrefix,
      receipt_footer: input.receiptFooter,
      close_needs_second_approver: input.closeNeedsSecondApprover,
      configured_at: new Date().toISOString(),
    },
    currency,
  );
  if (!Object.values(settings.paymentMethods).some(Boolean)) return { ok: false, error: "Keep at least one payment method on." };
  if (settings.dropRequired && !settings.dropLimit) return { ok: false, error: "Enter the amount over which a cash drop is required." };
  const { error } = await service
    .schema("hotel")
    .from("cashier_settings")
    .upsert(
      {
        tenant_id: tenantId,
        default_opening_float: settings.defaultOpeningFloat,
        variance_tolerance: settings.varianceTolerance,
        denominations: settings.denominations,
        payment_methods: settings.paymentMethods,
        drop_required: settings.dropRequired,
        drop_limit: settings.dropLimit,
        receipt_prefix: settings.receiptPrefix,
        receipt_footer: settings.receiptFooter || null,
        close_needs_second_approver: settings.closeNeedsSecondApprover,
        configured_at: new Date().toISOString(),
        updated_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "tenant_id" },
    );
  if (error) return { ok: false, error: /cashier_settings/.test(error.message) ? "The Cashier tables aren't set up yet. Run the Cashier migration first." : error.message };
  return { ok: true, settings: { ...settings, configured: true } };
}
