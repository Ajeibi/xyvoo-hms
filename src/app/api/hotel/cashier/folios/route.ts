import { NextResponse } from "next/server";
import { getBusinessDate } from "@/lib/hms/business-date";
import { isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { countBuckets, listSettleable, type SettleBucket } from "@/lib/hms/cashier/folios";
import { isIsoDate } from "@/lib/hms/reports/dates";

const BUCKETS = ["all", "departing_today", "owing", "part_paid", "city_ledger"];
const num = (v: string | null) => {
  if (v == null || v === "") return undefined;
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
};

/** GET /api/hotel/cashier/folios?slug=&q=&bucket=&from=&to=&min=&max=&method= — bills waiting to be settled, in the cashier's restricted shape. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = await requireCashier(url.searchParams.get("slug"), "cashier-folios");
  if (isFailure(auth)) return auth;
  const info = await getBusinessDate(auth.service, auth.tenant.id);
  const bucket = url.searchParams.get("bucket") ?? "all";
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const rows = await listSettleable(auth.service, auth.tenant.id, info.businessDate, {
    q: url.searchParams.get("q") ?? undefined,
    bucket: (BUCKETS.includes(bucket) ? bucket : "all") as SettleBucket | "all",
    from: isIsoDate(from) ? from : undefined,
    to: isIsoDate(to) ? to : undefined,
    minAmount: num(url.searchParams.get("min")),
    maxAmount: num(url.searchParams.get("max")),
    method: url.searchParams.get("method") || undefined,
  });
  return NextResponse.json({ rows, counts: countBuckets(rows), businessDate: info.businessDate });
}
