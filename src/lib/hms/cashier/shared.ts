/** Pure helpers the Cashier screens use in the browser. No server imports, so client components can load this file. */

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Notes and coins counted: { "1000": 3, "500": 2 } plus any loose amount. */
export function countTotal(denominations: Record<string, number>, other = 0): number {
  let total = 0;
  for (const [value, qty] of Object.entries(denominations)) {
    const v = Number(value);
    const q = Math.floor(Number(qty));
    if (!(v > 0) || !(q > 0)) continue;
    total += v * q;
  }
  const extra = Number(other);
  return round2(total + (Number.isFinite(extra) ? Math.max(0, extra) : 0));
}

export type VarianceCheck = { variance: number; withinTolerance: boolean; needsReason: boolean };

/** Counted against expected. Beyond the hotel's tolerance a reason is needed and the shift is flagged for a manager. */
export function checkVariance(counted: number, expected: number, tolerance: number): VarianceCheck {
  const variance = round2(counted - expected);
  const within = Math.abs(variance) <= tolerance + 0.0001;
  return { variance, withinTolerance: within, needsReason: !within };
}

export type SettleBucketKey = "departing_today" | "owing" | "part_paid" | "city_ledger";
export const BUCKET_LABEL: Record<SettleBucketKey, string> = {
  departing_today: "Departing today",
  owing: "Checked out, owes",
  part_paid: "Part paid",
  city_ledger: "On account (city ledger)",
};
