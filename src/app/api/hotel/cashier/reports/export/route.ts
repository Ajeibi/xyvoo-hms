import { NextResponse } from "next/server";
import { getBusinessDate } from "@/lib/hms/business-date";
import { cashierContext, isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { buildCashierReport, isCashierReportKey } from "@/lib/hms/cashier/reports";
import { isIsoDate, monthStart } from "@/lib/hms/reports/dates";
import { buildReportFile, REPORT_FILE_TYPES, reportFileName, type ReportFileFormat } from "@/lib/hms/reports/export";

/** GET /api/hotel/cashier/reports/export?slug=&report=&format=csv|pdf|xlsx&from=&to= — a cashier's own figures; the head of department, Accounts and managers get everyone's. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const auth = await requireCashier(url.searchParams.get("slug"), "cashier-reports");
    if (isFailure(auth)) return auth;
    const key = url.searchParams.get("report") ?? "";
    const format = url.searchParams.get("format") as ReportFileFormat | null;
    if (!isCashierReportKey(key)) return NextResponse.json({ error: "That report does not exist." }, { status: 404 });
    if (!format || !(format in REPORT_FILE_TYPES)) return NextResponse.json({ error: "Pick Excel, PDF or CSV." }, { status: 400 });
    const [ctx, info] = await Promise.all([cashierContext(auth), getBusinessDate(auth.service, auth.tenant.id)]);
    const f = url.searchParams.get("from");
    const t = url.searchParams.get("to");
    const from = isIsoDate(f) ? f : monthStart(info.businessDate);
    const to = isIsoDate(t) ? t : info.businessDate;
    const [a, b] = from <= to ? [from, to] : [to, from];
    const document = await buildCashierReport(key, { service: auth.service, tenantId: auth.tenant.id, currency: ctx.currency, timeZone: info.timeZone, cashierId: auth.seesAll ? null : auth.user.id }, a, b);
    const body = await buildReportFile(document, format, ctx.hotelName);
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": REPORT_FILE_TYPES[format].contentType,
        "Content-Disposition": `attachment; filename="${reportFileName(document, format, `${a}-to-${b}`)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("[cashier reports export]", e);
    return NextResponse.json({ error: "Failed to build the report." }, { status: 500 });
  }
}
