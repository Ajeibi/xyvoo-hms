import { NextResponse } from "next/server";
import { z } from "zod";
import { holdForManager } from "@/lib/hms/manager/spend";
import { money } from "@/lib/hms/manager/rules";
import { getAlreadyPaidByBillId } from "@/lib/hms/vendor-bill-payments";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getAccountsCapabilities } from "@/lib/hms/accounts-rbac";
import { createPaymentRun, listPaymentRuns } from "@/lib/hms/vendor-bill-payments";

const PostBody = z.object({
  slug: z.string().min(1),
  paymentDate: z.string().min(1),
  bankAccountId: z.string().uuid(),
  reference: z.string().max(80).optional(),
  bills: z.array(z.object({ billId: z.string().uuid(), amount: z.number().positive().optional() })).min(1),
});

async function findApAccountId(auth: { service: import("@supabase/supabase-js").SupabaseClient; tenant: { id: string } }) {
  const { data } = await auth.service
    .schema("hotel")
    .from("chart_of_accounts")
    .select("id")
    .eq("tenant_id", auth.tenant.id)
    .eq("code", "2000")
    .eq("is_active", true)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get("slug");
    if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });

    const auth = await requireHotelApiMember(slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getAccountsCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canAccess) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const payments = await listPaymentRuns(auth.service, auth.tenant.id);
    return NextResponse.json({ payments });
  } catch (e) {
    console.error("[vendor-bill-payments GET]", e);
    return NextResponse.json({ error: "Failed to load payment runs." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = PostBody.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getAccountsCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canRecordPayment) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const apAccountId = await findApAccountId(auth);
    if (!apAccountId) {
      return NextResponse.json(
        { error: "No active 'Accounts Payable' account (code 2000) found." },
        { status: 503 },
      );
    }

    const run = { paymentDate: body.paymentDate, bankAccountId: body.bankAccountId, apAccountId, reference: body.reference ?? null };
    const billIds = body.bills.map((b) => b.billId);
    const h = auth.service.schema("hotel");
    const [{ data: rows }, { data: bank }, paid] = await Promise.all([
      h.from("vendor_bills").select("id, bill_reference, total, currency, status, vendor_id").eq("tenant_id", auth.tenant.id).in("id", billIds),
      h.from("chart_of_accounts").select("name").eq("tenant_id", auth.tenant.id).eq("id", body.bankAccountId).maybeSingle(),
      getAlreadyPaidByBillId(auth.service, auth.tenant.id, billIds),
    ]);
    const { data: vendors } = await h.from("vendors").select("id, name").eq("tenant_id", auth.tenant.id).in("id", (rows ?? []).map((r) => r.vendor_id as string));
    const vendorName = new Map((vendors ?? []).map((v) => [v.id as string, v.name as string]));
    // The exact amounts are fixed now, so what is approved is what gets paid.
    const bills = body.bills.map((b) => {
      const row = rows?.find((r) => r.id === b.billId);
      return { billId: b.billId, row, amount: b.amount ?? Math.round(((Number(row?.total) || 0) - (paid.get(b.billId) ?? 0)) * 100) / 100 };
    });
    // A bill that can't be paid is refused by createPaymentRun below, with its reason, instead of being sent on.
    if (bills.every((b) => b.row?.status === "approved" && b.amount > 0 && b.amount <= Number(b.row.total) - (paid.get(b.billId) ?? 0) + 0.01)) {
      const names = [...new Set(bills.map((b) => vendorName.get(b.row!.vendor_id as string) ?? "a supplier"))];
      const held = await holdForManager(auth, {
        kind: "supplier_payment",
        title: `Pay ${names.join(", ")}`,
        amount: Math.round(bills.reduce((s, b) => s + b.amount, 0) * 100) / 100,
        detail: [
          ...bills.map((b) => ({ label: `${vendorName.get(b.row!.vendor_id as string) ?? "Supplier"}, bill ${(b.row!.bill_reference as string | null) ?? b.billId.slice(0, 8)}`, value: money(b.amount, b.row!.currency as string) })),
          { label: "Paid from", value: (bank?.name as string | undefined) ?? "Bank" },
          { label: "Payment date", value: body.paymentDate },
        ],
        payload: { ...run, bills: bills.map(({ billId, amount }) => ({ billId, amount })) },
        subject: [...billIds].sort().join(","),
      });
      if (held) return held.ok ? NextResponse.json({ ok: true, held: true, message: held.message }) : NextResponse.json({ error: held.error }, { status: 409 });
    }

    const result = await createPaymentRun(auth.service, { ...run, tenantId: auth.tenant.id, bills: body.bills, createdBy: auth.user.id });

    if (!result.ok) return NextResponse.json({ error: result.error, paidBillIds: result.paidBillIds }, { status: 400 });
    return NextResponse.json({ ok: true, id: result.id, paidBillIds: result.paidBillIds });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[vendor-bill-payments POST]", e);
    return NextResponse.json({ error: "Failed to record payment." }, { status: 500 });
  }
}
