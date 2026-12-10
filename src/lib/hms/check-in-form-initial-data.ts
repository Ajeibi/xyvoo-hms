import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { BookingSource, MarketSegment } from "@/lib/hms/reservation-create-shared";
import { guestHasVipTag } from "@/lib/hms/front-desk-board";
import { normaliseGuestTitle } from "@/lib/hms/guest-title";
import type { DiscountScope } from "@/lib/hms/walk-in-pricing";
import type { AccompanyingAdultGuest, GuardianDetails, MinorGuest } from "@/lib/hms/walk-in-check-in-payload";
import { GUARDIAN_RELATIONSHIPS } from "@/lib/hms/guest-age";

export type CheckInFormInitialData = {
  title: string | null;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  /** Home address, when the guest gave one. */
  address?: string | null;
  nationality: string;
  idType: "passport" | "national_id" | "drivers_license";
  idNumber: string;
  idExpiryDate: string;
  dateOfBirth: string;
  arrivalDate: string;
  arrivalTime: string;
  departureDate: string;
  departureTime: string;
  adults: number;
  children: number;
  infants: number;
  additionalAdults: AccompanyingAdultGuest[];
  childGuests: MinorGuest[];
  infantGuests: MinorGuest[];
  /** The parent or guardian on file when the main guest is under 18. */
  guardian: GuardianDetails | null;
  purposeOfVisit: "leisure" | "business" | "transit";
  roomTypeCode: string;
  roomCode: string | null;
  /** The room the guest asked for (a wish, not a hold). */
  requestedRoomCode: string | null;
  discountPercent: number;
  discountScope: DiscountScope;
  /** The promo code that gave this booking its discount, when one did. */
  discountCode: string | null;
  taxExemptVat: boolean;
  taxExemptServiceCharge: boolean;
  taxExemptStateLevy: boolean;
  taxExemptStampLevy: boolean;
  taxExemptionReason: string | null;
  taxExemptionDocRef: string | null;
  settlementMethod: "cash" | "card" | "pos" | "split" | "direct_bill" | "partial_credit";
  settlementType: string | null;
  cardLast4: string | null;
  cardExpiry: string | null;
  billToAccount: string | null;
  poNumber: string | null;
  billToContactName: string | null;
  billToContactPhone: string | null;
  billToContactEmail: string | null;
  preauthAmount: number | null;
  guestRemarksReservation: string | null;
  guestRemarksCheckIn: string | null;
  guestRemarksCheckOut: string | null;
  guaranteeReleaseDate: string | null;
  minPaymentPerDayToExtend: number | null;
  seasonCode: string | null;
  rateType: "rack" | "corporate" | "walk_in_bar" | "promotional";
  marketSegment: MarketSegment;
  source: BookingSource;
  bookingChannel: string | null;
  travelAgentName: string | null;
  travelAgentId: string | null;
  commissionPlan: string | null;
  commissionValue: number | null;
  voucherNumber: string | null;
  showRateOnRegistrationCard: boolean;
  generateBill: boolean;
  /** The rate plan the booking was made on, if any, so check-in prices the stay the same way. */
  ratePlanCode: string | null;
  rateOverridden: boolean;
  rateOverrideReason: string | null;
  immigrationRegistrationRequired: boolean;
  vipFlag: boolean;
};

type GuestFullRow = {
  id: string;
  title: string | null;
  first_name: string;
  last_name: string;
  phone: string;
  email: string;
  address?: string | null;
  nationality: string;
  id_type: "passport" | "national_id" | "drivers_license";
  id_number: string;
  id_expiry_date: string;
  date_of_birth: string;
  tags?: unknown;
};

const GUEST_SELECT = "id,title,first_name,last_name,phone,email,address,nationality,id_type,id_number,id_expiry_date,date_of_birth,tags";

/** The booking form saves stand-in values when it does not know a detail yet. The check-in form starts those empty. */
const realId = (v: string | null | undefined) => (v && !/^PENDING-/i.test(v.trim()) ? v : "");
const realDate = (v: string) => (v === "9999-12-31" || v === "1900-01-01" ? "" : v);

function ymd(iso: string) {
  return iso.slice(0, 10);
}

function hhmm(iso: string) {
  return iso.slice(11, 16);
}

function guestTitleToPayload(title: string | null): AccompanyingAdultGuest["title"] {
  return normaliseGuestTitle(title);
}

/** Loads an existing "confirmed" reservation's full guest/stay/billing detail, shaped to seed
 * FrontDeskCheckInForm's fields — completing check-in reuses the exact same rich form instead of
 * re-collecting data that was already captured when the reservation was booked. */
export async function getCheckInFormInitialData(
  tenantId: string,
  reservationId: string,
): Promise<{
  initialData: CheckInFormInitialData;
  confirmationCode: string;
  guestName: string;
  status: string;
} | null> {
  const supabase = createServerSupabaseClient();

  const { data: reservation } = await supabase
    .schema("hotel")
    .from("reservations")
    .select(
      `id,confirmation_code,status,arrival_at,departure_at,adults,purpose_of_visit,room_type_code,room_unit_id,requested_room_unit_id,
       rate_type,season_code,rate_overridden,rate_override_reason,show_rate_on_registration_card,
       tax_exemption_reason,tax_exemption_doc_ref,settlement_method,preauth_amount,bill_to_account,po_number,bill_to_contact_name,bill_to_contact_phone,bill_to_contact_email,
       min_payment_per_day,booking_channel,market_segment,source,travel_agent_name,travel_agent_vendor_id,commission_plan,commission_value,
       voucher_number,vip_flag,discount_package_code,generate_bill,immigration_registration_required,pricing_snapshot,remarks_by_phase,
       guarantee_release_date,reservation_guests(is_primary,relationship,guests(${GUEST_SELECT}))`,
    )
    .eq("tenant_id", tenantId)
    .eq("id", reservationId)
    .maybeSingle();

  if (!reservation) return null;

  const links = (reservation.reservation_guests ?? []) as unknown as {
    is_primary: boolean;
    relationship: string | null;
    guests: GuestFullRow | GuestFullRow[] | null;
  }[];

  const guestOf = (l: (typeof links)[number]) => (Array.isArray(l.guests) ? (l.guests[0] ?? null) : l.guests);

  const primaryLink = links.find((l) => l.is_primary) ?? links[0];
  const primary = primaryLink ? guestOf(primaryLink) : null;
  if (!primary) return null;

  let roomCode: string | null = null;
  if (reservation.room_unit_id) {
    const { data: unit } = await supabase
      .schema("hotel")
      .from("room_units")
      .select("room_code")
      .eq("id", reservation.room_unit_id)
      .maybeSingle();
    roomCode = (unit?.room_code as string | undefined) ?? null;
  }

  let requestedRoomCode: string | null = null;
  if (reservation.requested_room_unit_id) {
    const { data: unit } = await supabase
      .schema("hotel")
      .from("room_units")
      .select("room_code")
      .eq("id", reservation.requested_room_unit_id)
      .maybeSingle();
    requestedRoomCode = (unit?.room_code as string | undefined) ?? null;
  }

  const additionalAdults: AccompanyingAdultGuest[] = links
    .filter((l) => l !== primaryLink && l.relationship === "adult")
    .map(guestOf)
    .filter((g): g is GuestFullRow => Boolean(g))
    .map((g) => ({
      title: guestTitleToPayload(g.title),
      firstName: g.first_name,
      lastName: g.last_name,
      phone: g.phone,
      email: g.email,
      nationality: g.nationality,
      idType: g.id_type,
      idNumber: g.id_number,
      idExpiryDate: g.id_type === "national_id" ? null : ymd(g.id_expiry_date),
      dateOfBirth: ymd(g.date_of_birth),
    }));

  const guardianLink = links.find((l) => l !== primaryLink && (GUARDIAN_RELATIONSHIPS as readonly string[]).includes(l.relationship ?? ""));
  const guardianRow = guardianLink ? guestOf(guardianLink) : null;
  const guardian: GuardianDetails | null = guardianRow
    ? {
        relationship: guardianLink!.relationship as GuardianDetails["relationship"],
        title: guestTitleToPayload(guardianRow.title),
        firstName: guardianRow.first_name,
        lastName: guardianRow.last_name,
        phone: guardianRow.phone,
        email: guardianRow.email,
        nationality: guardianRow.nationality,
        idType: guardianRow.id_type,
        idNumber: guardianRow.id_number,
        idExpiryDate: guardianRow.id_type === "national_id" ? null : ymd(guardianRow.id_expiry_date),
        dateOfBirth: ymd(guardianRow.date_of_birth),
      }
    : null;

  const minorGuestsOf = (relationship: "child" | "infant"): MinorGuest[] =>
    links
      .filter((l) => l !== primaryLink && l.relationship === relationship)
      .map(guestOf)
      .filter((g): g is GuestFullRow => Boolean(g))
      .map((g) => ({
        firstName: g.first_name,
        lastName: g.last_name,
        dateOfBirth: ymd(g.date_of_birth),
        nationality: g.nationality,
      }));

  const snapshot = (reservation.pricing_snapshot ?? {}) as Record<string, unknown>;
  const taxExemptions = (snapshot.taxExemptions ?? {}) as Record<string, unknown>;
  const settlementSnapshot = (snapshot.settlement ?? {}) as Record<string, unknown>;
  const remarksByPhase = (reservation.remarks_by_phase ?? {}) as Record<string, unknown>;

  const initialData: CheckInFormInitialData = {
    title: normaliseGuestTitle(primary.title),
    firstName: primary.first_name,
    lastName: primary.last_name,
    phone: primary.phone,
    email: primary.email,
    address: primary.address ?? null,
    nationality: primary.nationality,
    idType: primary.id_type,
    idNumber: realId(primary.id_number),
    idExpiryDate: primary.id_type === "national_id" ? "" : realDate(ymd(primary.id_expiry_date)),
    dateOfBirth: realDate(ymd(primary.date_of_birth)),
    arrivalDate: ymd(reservation.arrival_at as string),
    arrivalTime: hhmm(reservation.arrival_at as string),
    departureDate: ymd(reservation.departure_at as string),
    departureTime: hhmm(reservation.departure_at as string),
    adults: reservation.adults as number,
    children: minorGuestsOf("child").length,
    infants: minorGuestsOf("infant").length,
    additionalAdults,
    childGuests: minorGuestsOf("child"),
    infantGuests: minorGuestsOf("infant"),
    guardian,
    purposeOfVisit: reservation.purpose_of_visit as CheckInFormInitialData["purposeOfVisit"],
    roomTypeCode: reservation.room_type_code as string,
    roomCode,
    requestedRoomCode,
    discountPercent: typeof snapshot.discountPercent === "number" ? snapshot.discountPercent : 0,
    discountScope: (snapshot.discountScope as DiscountScope | undefined) ?? "none",
    discountCode: (reservation.discount_package_code as string | null | undefined) ?? null,
    taxExemptVat: Boolean(taxExemptions.vat),
    taxExemptServiceCharge: Boolean(taxExemptions.serviceCharge),
    taxExemptStateLevy: Boolean(taxExemptions.stateLevy),
    taxExemptStampLevy: Boolean(taxExemptions.stampLevy),
    taxExemptionReason: reservation.tax_exemption_reason as string | null,
    taxExemptionDocRef: reservation.tax_exemption_doc_ref as string | null,
    settlementMethod: reservation.settlement_method as CheckInFormInitialData["settlementMethod"],
    settlementType: (settlementSnapshot.settlementType as string | null | undefined) ?? null,
    cardLast4: (settlementSnapshot.cardLast4 as string | null | undefined) ?? null,
    cardExpiry: (settlementSnapshot.cardExpiry as string | null | undefined) ?? null,
    billToAccount: reservation.bill_to_account as string | null,
    poNumber: reservation.po_number as string | null,
    billToContactName: (reservation.bill_to_contact_name as string | null) ?? null,
    billToContactPhone: (reservation.bill_to_contact_phone as string | null) ?? null,
    billToContactEmail: (reservation.bill_to_contact_email as string | null) ?? null,
    preauthAmount: reservation.preauth_amount as number | null,
    guestRemarksReservation: (remarksByPhase.reservation as string | undefined) || null,
    guestRemarksCheckIn: (remarksByPhase.check_in as string | undefined) || null,
    guestRemarksCheckOut: (remarksByPhase.check_out as string | undefined) || null,
    guaranteeReleaseDate: reservation.guarantee_release_date as string | null,
    minPaymentPerDayToExtend: reservation.min_payment_per_day as number | null,
    seasonCode: reservation.season_code as string | null,
    rateType: reservation.rate_type as CheckInFormInitialData["rateType"],
    marketSegment: reservation.market_segment as CheckInFormInitialData["marketSegment"],
    source: reservation.source as CheckInFormInitialData["source"],
    bookingChannel: reservation.booking_channel as string | null,
    travelAgentName: reservation.travel_agent_name as string | null,
    travelAgentId: (reservation.travel_agent_vendor_id as string | null) ?? null,
    commissionPlan: reservation.commission_plan as string | null,
    commissionValue: reservation.commission_value as number | null,
    voucherNumber: reservation.voucher_number as string | null,
    showRateOnRegistrationCard: reservation.show_rate_on_registration_card as boolean,
    generateBill: reservation.generate_bill as boolean,
    ratePlanCode: typeof snapshot.ratePlanCode === "string" && snapshot.ratePlanCode ? snapshot.ratePlanCode : null,
    rateOverridden: reservation.rate_overridden as boolean,
    rateOverrideReason: reservation.rate_override_reason as string | null,
    immigrationRegistrationRequired: reservation.immigration_registration_required as boolean,
    // VIP on this booking, or a guest who is VIP from an earlier stay.
    vipFlag: Boolean(reservation.vip_flag) || guestHasVipTag(primary as { tags?: unknown } as Parameters<typeof guestHasVipTag>[0]),
  };

  const guestName = `${primary.first_name} ${primary.last_name}`.trim();

  return {
    initialData,
    confirmationCode: reservation.confirmation_code as string,
    guestName,
    status: reservation.status as string,
  };
}
