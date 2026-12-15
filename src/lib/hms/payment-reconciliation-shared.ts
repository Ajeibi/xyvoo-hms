import { z } from "zod";
import type { ConfirmMethod } from "@/lib/hms/payment-confirmation-shared";

/*
 * Reconciliation of "confirm later" payments (CP-13). Pure, so the screen, the server and the tests agree:
 *   - cash is matched against the person's cash-up for that day: a cash-up that balanced matches it, one with a
 *     variance flags it with the variance;
 *   - card machine payments are matched per machine per day: the settlement total accounting entered for the machine
 *     against what the HMS recorded on it that day;
 *   - bank transfers are matched one by one against the lines of an imported bank statement (amount, then reference
 *     and date).
 * Matched payments can be confirmed in bulk; a mismatch shows the difference. Nothing here decides on its own.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A payment waiting for accounting (mode "later", or one that went ahead on the fallback). */
export type ReconItem = {
  id: string;
  method: ConfirmMethod;
  amount: number;
  reference: string | null;
  /** The hotel's day it was taken (YYYY-MM-DD, hotel time). */
  date: string;
  askedBy: string | null;
  posTerminalId: string | null;
};

export type CashupFact = { id: string; date: string; personId: string; variance: number; status: string };
export type PosSettlementFact = { id: string; date: string; posTerminalId: string | null; total: number };
/** Every card machine payment the HMS recorded (waiting or already confirmed, never rejected). */
export type PosTaking = { date: string; posTerminalId: string | null; amount: number };
export type StatementLineFact = { id: string; date: string; amount: number; reference: string | null; description: string };

export type ReconStatus = "matched" | "mismatch" | "unmatched";
export const RECON_STATUS_LABEL: Record<ReconStatus, string> = {
  matched: "Matched",
  mismatch: "Doesn't match",
  unmatched: "Nothing to match yet",
};

export type ReconResult = {
  id: string;
  status: ReconStatus;
  /** What it was matched against, e.g. "cashup:<id>", "pos:<settlement id>", "bank_line:<id>". Kept on the payment once confirmed. */
  matchRef: string | null;
  /** Counted, settled or banked minus recorded. Positive: more came in than the HMS shows. */
  difference: number | null;
  note: string;
};

/** How far apart (days) a transfer and its bank line may be: banks post a day or two late. */
export const TRANSFER_DAY_WINDOW = 3;

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The reference shows on the bank line (its reference or description). Short references are ignored: too many false hits. */
export function referenceOnLine(reference: string | null, line: Pick<StatementLineFact, "reference" | "description">): boolean {
  const ref = norm(reference);
  if (ref.length < 4) return false;
  return norm(line.reference).includes(ref) || norm(line.description).includes(ref);
}

export function posKey(date: string, posTerminalId: string | null) {
  return `${date}|${posTerminalId ?? ""}`;
}

export function matchPayments(input: {
  items: ReconItem[];
  cashups: CashupFact[];
  settlements: PosSettlementFact[];
  posTakings: PosTaking[];
  statementLines: StatementLineFact[];
  /** Bank lines already used by a confirmed payment. */
  usedLineIds?: Iterable<string>;
}): ReconResult[] {
  const results = new Map<string, ReconResult>();

  // Cash: the person's cash-up for that day.
  for (const item of input.items.filter((i) => i.method === "cash")) {
    const cashup = input.cashups.find((c) => c.date === item.date && c.personId === item.askedBy && c.status !== "returned");
    if (!cashup) {
      results.set(item.id, { id: item.id, status: "unmatched", matchRef: null, difference: null, note: "No cash-up from the person who took it for that day yet." });
    } else if (Math.abs(cashup.variance) < 0.01) {
      results.set(item.id, { id: item.id, status: "matched", matchRef: `cashup:${cashup.id}`, difference: 0, note: "Their cash-up for the day balanced." });
    } else {
      const v = round2(cashup.variance);
      results.set(item.id, {
        id: item.id,
        status: "mismatch",
        matchRef: `cashup:${cashup.id}`,
        difference: v,
        note: `Their cash-up for the day is ${v > 0 ? "over" : "short"} by ${Math.abs(v).toLocaleString("en-NG", { minimumFractionDigits: 2 })}.`,
      });
    }
  }

  // Card machine: the settlement for that machine and day against everything recorded on it.
  const takings = new Map<string, number>();
  for (const t of input.posTakings) takings.set(posKey(t.date, t.posTerminalId), round2((takings.get(posKey(t.date, t.posTerminalId)) ?? 0) + t.amount));
  for (const item of input.items.filter((i) => i.method === "pos")) {
    const key = posKey(item.date, item.posTerminalId);
    const settlement = input.settlements.find((s) => posKey(s.date, s.posTerminalId) === key);
    const recorded = takings.get(key) ?? item.amount;
    if (!settlement) {
      results.set(item.id, { id: item.id, status: "unmatched", matchRef: null, difference: null, note: "No settlement total entered for this machine and day yet." });
      continue;
    }
    const diff = round2(settlement.total - recorded);
    results.set(
      item.id,
      Math.abs(diff) < 0.01
        ? { id: item.id, status: "matched", matchRef: `pos:${settlement.id}`, difference: 0, note: "The machine's settlement equals what was recorded on it that day." }
        : {
            id: item.id,
            status: "mismatch",
            matchRef: `pos:${settlement.id}`,
            difference: diff,
            note: `The machine settled ${diff > 0 ? "more" : "less"} than was recorded on it that day.`,
          },
    );
  }

  // Bank transfers: one bank line each. Exact amount first (reference, then nearest date), largest payments first.
  const used = new Set(input.usedLineIds ?? []);
  const lines = input.statementLines.filter((l) => l.amount > 0);
  const transfers = input.items.filter((i) => i.method === "transfer").sort((a, b) => b.amount - a.amount || a.date.localeCompare(b.date));
  const near = (item: ReconItem, l: StatementLineFact) => {
    const d = dayDiff(l.date, item.date);
    return d >= -1 && d <= TRANSFER_DAY_WINDOW;
  };
  for (const item of transfers) {
    const exact = lines
      .filter((l) => !used.has(l.id) && near(item, l) && Math.abs(l.amount - item.amount) < 0.01)
      .sort(
        (a, b) =>
          Number(referenceOnLine(item.reference, b)) - Number(referenceOnLine(item.reference, a)) ||
          Math.abs(dayDiff(a.date, item.date)) - Math.abs(dayDiff(b.date, item.date)),
      );
    if (exact[0]) {
      used.add(exact[0].id);
      results.set(item.id, {
        id: item.id,
        status: "matched",
        matchRef: `bank_line:${exact[0].id}`,
        difference: 0,
        note: referenceOnLine(item.reference, exact[0]) ? "Same amount and reference on the bank statement." : "Same amount on the bank statement, within a few days.",
      });
      continue;
    }
    const byRef = lines.find((l) => !used.has(l.id) && near(item, l) && referenceOnLine(item.reference, l));
    if (byRef) {
      const diff = round2(byRef.amount - item.amount);
      results.set(item.id, {
        id: item.id,
        status: "mismatch",
        matchRef: `bank_line:${byRef.id}`,
        difference: diff,
        note: `The bank line with this reference is ${diff > 0 ? "more" : "less"} than the payment recorded.`,
      });
      continue;
    }
    results.set(item.id, { id: item.id, status: "unmatched", matchRef: null, difference: null, note: "Not on an imported bank statement yet." });
  }

  return input.items.map((i) => results.get(i.id)!).filter(Boolean);
}

/** Totals for the screen's header. */
export function reconSummary(results: ReconResult[], items: Pick<ReconItem, "id" | "amount">[]) {
  const amount = new Map(items.map((i) => [i.id, i.amount]));
  const out = { matched: { count: 0, amount: 0 }, mismatch: { count: 0, amount: 0 }, unmatched: { count: 0, amount: 0 } };
  for (const r of results) {
    out[r.status].count += 1;
    out[r.status].amount = round2(out[r.status].amount + (amount.get(r.id) ?? 0));
  }
  return out;
}

export const posSettlementSchema = z.object({
  slug: z.string().min(1),
  posTerminalId: z.string().uuid().nullable(),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the day."),
  total: z.number().min(0).max(1_000_000_000),
  notes: z.string().trim().max(300).optional(),
});

export const bulkConfirmSchema = z.object({
  slug: z.string().min(1),
  ids: z.array(z.string().uuid()).min(1, "Pick at least one payment.").max(500),
});
