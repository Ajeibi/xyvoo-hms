import { NextResponse } from "next/server";
import { requireHotelApiMember, requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { reachesAnySection } from "@/lib/hms/department-merges";
import {
  confirmerOf,
  listPaymentConfirmations,
  loadPaymentConfirmationRules,
  stayConfirmationWarnings,
} from "@/lib/hms/payment-confirmation";
import { INBOX_FILTERS, canConfirmPayments, type InboxFilter } from "@/lib/hms/payment-confirmation-shared";

/*
 * GET ?slug=&filter=waiting|unconfirmed|rejected|confirmed   accounting's inbox (CP-8)
 * GET ?slug=&reservationId=                                  the warnings a stay and its bill show (CP-10)
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const reservationId = url.searchParams.get("reservationId");

  if (reservationId) {
    const auth = await requireHotelApiSection(slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const warnings = await stayConfirmationWarnings(auth.service, auth.tenant.id, reservationId);
    return NextResponse.json({ warnings });
  }

  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const rules = await loadPaymentConfirmationRules(auth.service, auth.tenant.id);
  const person = await confirmerOf(auth.service, auth.tenant.id, auth.user.id);
  const canConfirm = canConfirmPayments(rules, person);
  const seesInbox =
    canConfirm ||
    reachesAnySection({ membershipRole: auth.role, departmentRole: auth.departmentRole, departmentRoles: auth.departmentRoles }, ["accounts-confirmations"]);
  if (!seesInbox) return NextResponse.json({ error: "Only accounting can see payments waiting for confirmation." }, { status: 403 });

  const raw = url.searchParams.get("filter") ?? "waiting";
  const filter: InboxFilter = (INBOX_FILTERS as readonly string[]).includes(raw) ? (raw as InboxFilter) : "waiting";
  const list = await listPaymentConfirmations(auth.service, auth.tenant.id, filter);
  return NextResponse.json({ ...list, ready: list.ready && rules.ready, canConfirm, filter });
}
