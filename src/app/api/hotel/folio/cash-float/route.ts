import { NextResponse } from "next/server";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { expectedCardInFloat, expectedCashInFloat } from "@/lib/hms/folio-refunds";
import { findMoneyShift } from "@/lib/hms/shifts/money-shift";

/*
 * Retired: the old hotel-wide "cash float". Each person now works their own money shift
 * (/api/hotel/cashier/shift, the Front Desk's "My shift" page). GET still answers with the
 * caller's own drawer for any old screen still open; opening or closing here is refused.
 */

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });
  const auth = await requireHotelApiSection(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const session = await findMoneyShift(auth.service, auth.tenant.id, auth.user.id, { desk: true });
  const [expected, card] = session
    ? await Promise.all([
        expectedCashInFloat(auth.service, session as unknown as { id: string; opening_balance: number }),
        expectedCardInFloat(auth.service, session as unknown as { tenant_id: string; opened_at: string; opened_by: string | null }),
      ])
    : [null, null];
  return NextResponse.json({ session, expected, card });
}

export async function POST() {
  return NextResponse.json({ error: "Open and close your drawer on My shift (Front Desk), where the count and cash-up live now." }, { status: 410 });
}
