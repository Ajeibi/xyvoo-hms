import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountType } from "@/lib/hms/chart-of-accounts";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** USALI groups: operated departments earn revenue and carry their own direct costs; everything
 * else is undistributed (administration, utilities, maintenance, depreciation, other income). */
export const PNL_DEPARTMENTS = ["rooms", "fb", "other", "undistributed"] as const;
export type PnlDepartment = (typeof PNL_DEPARTMENTS)[number];

export const PNL_DEPARTMENT_LABELS: Record<PnlDepartment, string> = {
  rooms: "Rooms",
  fb: "Food & beverage",
  other: "Other operated departments",
  undistributed: "Undistributed and other income",
};

const REVENUE_ACCOUNT_DEPARTMENT: Record<string, PnlDepartment> = { "4000": "rooms", "4100": "fb", "4200": "other" };
const EXPENSE_TAG_DEPARTMENT: Record<string, PnlDepartment> = {
  "front desk": "rooms",
  housekeeping: "rooms",
  rooms: "rooms",
  reservations: "rooms",
  kitchen: "fb",
  bar: "fb",
  "food & beverage": "fb",
  restaurant: "fb",
  spa: "other",
  laundry: "other",
};
/** Cost of goods sold is food and drink cost unless a line says otherwise. */
const EXPENSE_ACCOUNT_DEPARTMENT: Record<string, PnlDepartment> = { "5000": "fb" };

export type PnlLine = {
  accountCode: string;
  accountName: string;
  type: AccountType;
  department: string | null;
  debit: number;
  credit: number;
  /** Set on a point of sale's lines: they all belong to "Other operated departments", on the outlet's own row. */
  outletId?: string | null;
};

/** Revenue follows its account; an expense follows the department tag on its line, then its account. A point of sale's lines follow the outlet. */
export function departmentFor(line: Pick<PnlLine, "accountCode" | "type" | "department"> & { outletId?: string | null }): PnlDepartment {
  if (line.outletId) return "other";
  if (line.type === "revenue") return REVENUE_ACCOUNT_DEPARTMENT[line.accountCode] ?? "undistributed";
  const tag = (line.department ?? "").trim().toLowerCase();
  return EXPENSE_TAG_DEPARTMENT[tag] ?? EXPENSE_ACCOUNT_DEPARTMENT[line.accountCode] ?? "undistributed";
}

export type PnlAccountRow = { code: string; name: string; amount: number };
type PnlFigures = {
  revenue: number;
  costs: number;
  profit: number;
  /** Profit as a share of revenue; null with no revenue. */
  margin: number | null;
  revenueRows: PnlAccountRow[];
  costRows: PnlAccountRow[];
};
export type PnlOutletResult = PnlFigures & { outletId: string; name: string };
export type PnlDepartmentResult = PnlFigures & {
  department: PnlDepartment;
  label: string;
  /** "Other operated departments" only: each point of sale on its own row (its figures are also in the totals above). */
  outlets?: PnlOutletResult[];
};
export type DepartmentPnl = {
  departments: PnlDepartmentResult[];
  totalRevenue: number;
  totalCosts: number;
  netIncome: number;
};

type Bucket = { revenue: Map<string, PnlAccountRow>; cost: Map<string, PnlAccountRow> };
const newBucket = (): Bucket => ({ revenue: new Map(), cost: new Map() });

function addLine(b: Bucket, l: PnlLine) {
  const side = l.type === "revenue" ? b.revenue : b.cost;
  const amount = l.type === "revenue" ? l.credit - l.debit : l.debit - l.credit;
  const row = side.get(l.accountCode) ?? { code: l.accountCode, name: l.accountName, amount: 0 };
  row.amount += amount;
  side.set(l.accountCode, row);
}

function figures(b: Bucket): PnlFigures {
  const rows = (m: Map<string, PnlAccountRow>) =>
    [...m.values()].map((r) => ({ ...r, amount: round2(r.amount) })).filter((r) => r.amount !== 0).sort((a, b) => a.code.localeCompare(b.code));
  const revenueRows = rows(b.revenue);
  const costRows = rows(b.cost);
  const revenue = round2(revenueRows.reduce((s, r) => s + r.amount, 0));
  const costs = round2(costRows.reduce((s, r) => s + r.amount, 0));
  return { revenue, costs, profit: round2(revenue - costs), margin: revenue > 0 ? Math.round(((revenue - costs) / revenue) * 1000) / 10 : null, revenueRows, costRows };
}

/** `outletNames` gives each point of sale its label; an outlet with lines but no name shows as "Point of sale". */
export function buildDepartmentPnl(lines: PnlLine[], outletNames: ReadonlyMap<string, string> = new Map()): DepartmentPnl {
  const buckets = new Map<PnlDepartment, Bucket>();
  for (const d of PNL_DEPARTMENTS) buckets.set(d, newBucket());
  const byOutlet = new Map<string, Bucket>();

  for (const l of lines) {
    if (l.type !== "revenue" && l.type !== "expense") continue;
    addLine(buckets.get(departmentFor(l))!, l);
    if (l.outletId) {
      if (!byOutlet.has(l.outletId)) byOutlet.set(l.outletId, newBucket());
      addLine(byOutlet.get(l.outletId)!, l);
    }
  }

  const departments: PnlDepartmentResult[] = PNL_DEPARTMENTS.map((d) => {
    const base: PnlDepartmentResult = { department: d, label: PNL_DEPARTMENT_LABELS[d], ...figures(buckets.get(d)!) };
    if (d === "other" && byOutlet.size > 0) {
      base.outlets = [...byOutlet.entries()]
        .map(([outletId, b]) => ({ outletId, name: outletNames.get(outletId) ?? "Point of sale", ...figures(b) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    return base;
  });

  const totalRevenue = round2(departments.reduce((s, d) => s + d.revenue, 0));
  const totalCosts = round2(departments.reduce((s, d) => s + d.costs, 0));
  return { departments, totalRevenue, totalCosts, netIncome: round2(totalRevenue - totalCosts) };
}

type Raw = {
  debit: number;
  credit: number;
  department: string | null;
  outlet_id?: string | null;
  chart_of_accounts: { code: string; name: string; type: AccountType } | { code: string; name: string; type: AccountType }[] | null;
};

export async function getDepartmentPnl(
  service: SupabaseClient,
  tenantId: string,
  params: { dateFrom: string; dateTo: string },
): Promise<DepartmentPnl> {
  const lines: PnlLine[] = [];
  // outlet_id exists once the outlet accounting update has run; before that, read without it.
  let withOutlet = true;
  for (let from = 0; ; from += 1000) {
    const page = (cols: string) =>
      service
        .schema("hotel")
        .from("journal_entry_lines")
        .select(`${cols},chart_of_accounts!inner(code,name,type),journal_entries!inner(entry_date,closing_year)`)
        .eq("tenant_id", tenantId)
        .in("chart_of_accounts.type", ["revenue", "expense"])
        .is("journal_entries.closing_year", null)
        .gte("journal_entries.entry_date", params.dateFrom)
        .lte("journal_entries.entry_date", params.dateTo)
        .order("id", { ascending: true })
        .range(from, from + 999);
    let res = await page(withOutlet ? "debit,credit,department,outlet_id" : "debit,credit,department");
    if (res.error && withOutlet) {
      withOutlet = false;
      res = await page("debit,credit,department");
    }
    if (res.error) throw new Error(res.error.message);
    const data = res.data;
    for (const r of (data ?? []) as unknown as Raw[]) {
      const a = Array.isArray(r.chart_of_accounts) ? r.chart_of_accounts[0] : r.chart_of_accounts;
      if (!a) continue;
      lines.push({ accountCode: a.code, accountName: a.name, type: a.type, department: r.department, debit: Number(r.debit) || 0, credit: Number(r.credit) || 0, outletId: r.outlet_id ?? null });
    }
    if (!data || data.length < 1000) break;
  }
  const names = new Map<string, string>();
  if (lines.some((l) => l.outletId)) {
    const { data } = await service.schema("hotel").from("outlets").select("id,name").eq("tenant_id", tenantId);
    for (const o of data ?? []) names.set(String(o.id), String(o.name));
  }
  return buildDepartmentPnl(lines, names);
}
