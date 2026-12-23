import { z } from "zod";
import { GUEST_TITLE_MAX_LENGTH, normaliseGuestTitle } from "@/lib/hms/guest-title";
import { ADULT_AGE, GUARDIAN_RELATIONSHIPS, isMinorOn } from "@/lib/hms/guest-age";
import { checkInPaymentFields } from "@/lib/hms/checkin-payment-shared";
import { paymentConfirmationFields } from "@/lib/hms/payment-confirmation-shared";

/** Stored on the guest profile when ID type is national ID (no expiry on document; column is NOT NULL). */
export const NATIONAL_ID_ID_EXPIRY_PLACEHOLDER = "9999-12-31";

export const discountScopeSchema = z.enum([
  "none",
  "all_nights",
  "first_night",
  "last_night",
  "first_and_last",
]);

/** A salutation: one of the listed titles, or any custom text typed under "Other". */
export const guestTitleSchema = z.string().trim().max(GUEST_TITLE_MAX_LENGTH);

/** Full identity for adults accompanying the primary guest. */
export const accompanyingAdultGuestSchema = z.object({
  title: guestTitleSchema.optional().nullable(),
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  phone: z.string().max(40).optional().nullable(),
  email: z.union([z.string().email().max(120), z.literal("")]).optional().nullable(),
  nationality: z.string().length(2),
  idType: z.enum(["passport", "national_id", "drivers_license"]),
  idNumber: z.string().min(2).max(60),
  idExpiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** The parent or guardian of a main guest under 18. They must be an adult and reachable by phone. */
export const guardianSchema = accompanyingAdultGuestSchema.extend({
  relationship: z.enum(GUARDIAN_RELATIONSHIPS),
  phone: z.string().trim().min(5, "Enter the parent or guardian's phone number.").max(40),
});

/** Children and infants — name, DOB, nationality. */
export const minorGuestSchema = z.object({
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  nationality: z.string().length(2).optional().default("NG"),
});

export const walkInCheckInPayloadSchema = z
  .object({
    slug: z.string().min(1),
    /** false when this submission only creates a reservation (no room-occupied/folio side effects yet). */
    checkInNow: z.coerce.boolean().optional().default(true),
    /** When set, this submission completes check-in for an already-booked reservation (update) instead
     * of creating a brand-new one. */
    reservationId: z.string().uuid().optional(),
    /** The desk was told the room isn't clean and chose to check the guest in anyway. */
    confirmDirtyRoom: z.boolean().optional(),
    /** Hotel user attributed as having checked the guest in. Required only when checkInNow is true. */
    checkedInByUserId: z.string().uuid().optional(),
    title: guestTitleSchema.optional().nullable(),

    firstName: z.string().min(1).max(80),
    lastName: z.string().min(1).max(80),
    // Which of these the main guest must give is the hotel's choice (Settings > Check-in & payment rules).
    // The route checks them against those rules; here they may be left empty.
    phone: z.string().trim().max(40).optional().default(""),
    email: z.union([z.string().trim().email().max(120), z.literal("")]).optional().default(""),
    address: z.string().trim().max(240).optional().nullable(),
    nationality: z.union([z.string().trim().length(2), z.literal("")]).optional().default(""),
    idType: z.enum(["passport", "national_id", "drivers_license"]),
    idNumber: z.string().trim().max(60).optional().default(""),
    idExpiryDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional().default(""),
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),

    arrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    arrivalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    departureTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),

    adults: z.coerce.number().int().min(1).max(20),
    children: z.coerce.number().int().min(0).max(20).optional().default(0),
    infants: z.coerce.number().int().min(0).max(20).optional().default(0),

    /** Adults 2…N — one entry per additional adult. */
    additionalAdults: z.array(accompanyingAdultGuestSchema).optional().default([]),
    childGuests: z.array(minorGuestSchema).optional().default([]),
    infantGuests: z.array(minorGuestSchema).optional().default([]),
    /** Required when the main guest is under 18 on the arrival day. */
    guardian: guardianSchema.optional().nullable(),

    purposeOfVisit: z.enum(["leisure", "business", "transit"]).default("leisure"),

    roomTypeCode: z.string().min(1).max(40),
    roomCode: z.string().max(20).optional(),
    /** The room the guest asked for. A wish, not a hold: the booking goes through even if it is busy. */
    requestedRoomCode: z.string().max(20).optional().nullable(),

    /** Published BAR for the room type (server recomputes; must match within tolerance). */
    ratePerNightBar: z.coerce.number().min(0),

    discountPercent: z.coerce.number().min(0).max(100).default(0),
    discountScope: discountScopeSchema.default("none"),
    /** A promo code from the hotel's list. The server looks it up and sets the percent and nights itself. */
    discountCode: z.string().max(40).optional().nullable(),
    /** The manager's PIN, for a manual discount above the hotel's limit. Never stored. */
    managerPin: z.string().max(40).optional().nullable(),
    /** The owner or admin who approved the discount when the PIN is used. The server checks they are one. */
    discountApprovedBy: z.string().uuid().optional().nullable(),

    taxExemptVat: z.coerce.boolean().optional().default(false),
    taxExemptServiceCharge: z.coerce.boolean().optional().default(false),
    taxExemptStateLevy: z.coerce.boolean().optional().default(false),
    taxExemptStampLevy: z.coerce.boolean().optional().default(false),
    taxExemptionReason: z.string().max(500).optional().nullable(),
    taxExemptionDocRef: z.string().max(120).optional().nullable(),

    settlementMethod: z
      .enum(["cash", "card", "pos", "split", "direct_bill", "partial_credit"])
      .default("cash"),
    settlementType: z.string().max(80).optional().nullable(),
    cardLast4: z.string().max(4).optional().nullable(),
    cardExpiry: z.string().max(5).optional().nullable(),
    billToAccount: z.string().max(200).optional().nullable(),
    poNumber: z.string().max(80).optional().nullable(),
    billToContactName: z.string().max(200).optional().nullable(),
    billToContactPhone: z.string().max(40).optional().nullable(),
    billToContactEmail: z.string().max(200).optional().nullable(),
    preauthAmount: z.coerce.number().min(0).optional().nullable(),

    guestRemarksReservation: z.string().max(2000).optional().nullable(),
    guestRemarksCheckIn: z.string().max(2000).optional().nullable(),
    guestRemarksCheckOut: z.string().max(2000).optional().nullable(),

    guaranteeReleaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    minPaymentPerDayToExtend: z.coerce.number().min(0).optional().nullable(),

    seasonCode: z.string().max(40).optional().nullable(),
    rateType: z.enum(["rack", "corporate", "walk_in_bar", "promotional"]).default("walk_in_bar"),

    // A built-in value or one of the hotel's own; the route checks it against the hotel's list.
    marketSegment: z.string().trim().min(1).max(80).default("transient"),
    source: z.string().trim().min(1).max(80).default("walk_in"),
    bookingChannel: z.string().max(120).optional().nullable(),
    travelAgentName: z.string().max(120).optional().nullable(),
    /** A travel agent from the hotel's list; they earn commission on this stay. */
    travelAgentId: z.string().uuid().optional().nullable(),
    commissionPlan: z.string().max(120).optional().nullable(),
    commissionValue: z.coerce.number().min(0).optional().nullable(),

    voucherNumber: z.string().max(80).optional().nullable(),
    showRateOnRegistrationCard: z.coerce.boolean().optional().default(true),
    generateBill: z.coerce.boolean().optional().default(true),
    rateOverridden: z.coerce.boolean().optional().default(false),
    rateOverrideReason: z.string().max(500).optional().nullable(),
    immigrationRegistrationRequired: z.coerce.boolean().optional().default(false),

    vipFlag: z.coerce.boolean().optional(),

    // Payment before check-in (CP-5): money taken at the desk now, or who let the guest in without it.
    ...checkInPaymentFields,
    ...paymentConfirmationFields,
  })
  .superRefine((data, ctx) => {
    if (data.checkInNow && !data.checkedInByUserId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Select the staff member who checked this guest in.",
        path: ["checkedInByUserId"],
      });
    }

    const extraAdults = Math.max(0, data.adults - 1);
    const children = data.children ?? 0;
    const infants = data.infants ?? 0;

    if ((data.additionalAdults?.length ?? 0) !== extraAdults) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Enter details for all ${data.adults} adult(s) (${extraAdults} additional).`,
        path: ["additionalAdults"],
      });
    }
    if ((data.childGuests?.length ?? 0) !== children) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Enter details for all ${children} child guest(s).`,
        path: ["childGuests"],
      });
    }
    if ((data.infantGuests?.length ?? 0) !== infants) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Enter details for all ${infants} infant guest(s).`,
        path: ["infantGuests"],
      });
    }

    // A guest under 18 can't check in on their own: the stay holds their parent or guardian's details.
    if (isMinorOn(data.dateOfBirth, data.arrivalDate)) {
      if (!data.guardian) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `The main guest is under ${ADULT_AGE}. Enter the details of their parent or guardian.`,
          path: ["guardian"],
        });
      } else {
        if (isMinorOn(data.guardian.dateOfBirth, data.arrivalDate)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `The parent or guardian must be ${ADULT_AGE} or older.`,
            path: ["guardian", "dateOfBirth"],
          });
        }
        if (data.guardian.idType !== "national_id" && !data.guardian.idExpiryDate) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Enter the expiry date of the parent or guardian's ID.",
            path: ["guardian", "idExpiryDate"],
          });
        }
      }
    }

    for (const [i, g] of (data.additionalAdults ?? []).entries()) {
      if (g.idType !== "national_id" && !g.idExpiryDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "ID expiry is required for passport and driver's license.",
          path: ["additionalAdults", i, "idExpiryDate"],
        });
      }
    }
  });

export type WalkInCheckInPayload = z.infer<typeof walkInCheckInPayloadSchema>;
export type AccompanyingAdultGuest = z.infer<typeof accompanyingAdultGuestSchema>;
export type MinorGuest = z.infer<typeof minorGuestSchema>;
export type GuardianDetails = z.infer<typeof guardianSchema>;

export function guestTitleFromPayload(title: WalkInCheckInPayload["title"]): string | null {
  return normaliseGuestTitle(title);
}

export function resolveGuestIdExpiry(
  idType: "passport" | "national_id" | "drivers_license",
  idExpiryDate: string | null | undefined,
): string {
  if (idType === "national_id") return NATIONAL_ID_ID_EXPIRY_PLACEHOLDER;
  // The column can't be empty: an expiry the hotel does not ask for is kept as the placeholder.
  return idExpiryDate?.trim() || NATIONAL_ID_ID_EXPIRY_PLACEHOLDER;
}
