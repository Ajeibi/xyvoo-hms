import { NextResponse } from "next/server";
import { z } from "zod";
import { tellManager } from "@/lib/hms/manager/notices";
import { isFailure, requireApproval, requireCashier } from "@/lib/hms/cashier/auth";
import { getReceipt, listReceipts, logPrint, voidReceipt } from "@/lib/hms/cashier/receipts";
import { isIsoDate } from "@/lib/hms/reports/dates";

/**
 * GET  /api/hotel/cashier/receipts?slug=&id=            one receipt
 * GET  /api/hotel/cashier/receipts?slug=&q=&from=&to=&method=&status=   the register (a cashier sees their own; a head of department, Accounts and managers see all)
 * POST /api/hotel/cashier/receipts                      { action: print | void, id, reason?, approvalPin? }
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = await requireCashier(url.searchParams.get("slug"), "cashier-receipts");
  if (isFailure(auth)) return auth;
  const id = url.searchParams.get("id");
  if (id) {
    const receipt = z.string().uuid().safeParse(id).success ? await getReceipt(auth.service, auth.tenant.id, id) : null;
    if (!receipt || (!auth.seesAll && receipt.cashierId !== auth.user.id)) return NextResponse.json({ error: "That receipt wasn't found." }, { status: 404 });
    return NextResponse.json({ receipt });
  }
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const status = url.searchParams.get("status");
  const receipts = await listReceipts(auth.service, auth.tenant.id, {
    q: url.searchParams.get("q") ?? undefined,
    from: isIsoDate(from) ? from : undefined,
    to: isIsoDate(to) ? to : undefined,
    method: url.searchParams.get("method") || undefined,
    status: status === "valid" || status === "voided" ? status : "all",
    cashierId: auth.seesAll ? null : auth.user.id,
  });
  return NextResponse.json({ receipts });
}

const Print = z.object({ slug: z.string().min(1), action: z.literal("print"), id: z.string().uuid() });
const Void = z.object({ slug: z.string().min(1), action: z.literal("void"), id: z.string().uuid(), reason: z.string().min(1, "Say why the receipt is cancelled.").max(300), approvalPin: z.string().max(20).optional() });

export async function POST(req: Request) {
  try {
    const raw = await req.json();
    const auth = await requireCashier(typeof raw?.slug === "string" ? raw.slug : null, "cashier-receipts");
    if (isFailure(auth)) return auth;

    if (raw.action === "print") {
      const body = Print.parse(raw);
      const receipt = await getReceipt(auth.service, auth.tenant.id, body.id);
      if (!receipt || (!auth.seesAll && receipt.cashierId !== auth.user.id)) return NextResponse.json({ error: "That receipt wasn't found." }, { status: 404 });
      const printed = await logPrint(auth, receipt);
      return NextResponse.json({ ok: true, isCopy: printed.isCopy, receipt: printed.receipt });
    }

    if (raw.action === "void") {
      const body = Void.parse(raw);
      const receipt = await getReceipt(auth.service, auth.tenant.id, body.id);
      if (!receipt || (!auth.seesAll && receipt.cashierId !== auth.user.id)) return NextResponse.json({ error: "That receipt wasn't found." }, { status: 404 });
      const a = await requireApproval(auth, "void", body.approvalPin, { id: receipt.id, text: `cancelling receipt ${receipt.receiptNo}` });
      if (!a.ok) return a.response;
      const r = await voidReceipt(auth, body.id, body.reason, a.approver);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      await tellManager(auth, { type: "charge_voided", what: `Receipt ${receipt.receiptNo} cancelled`, amount: receipt.amount, reason: body.reason, approvedBy: a.approver?.name });
      return NextResponse.json({ ok: true, receipt: r.receipt });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
    console.error("[cashier receipts POST]", e);
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
