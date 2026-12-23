"use client";

import "react-phone-number-input/style.css";
import type { FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { isValidPhoneNumber } from "react-phone-number-input";
import { CheckInFieldInfo, CheckInFieldLabelRow } from "@/components/hms/frontdesk/CheckInFieldInfo";
import { BusinessSourceFieldset, SeasonRateTypeFieldset } from "@/components/hms/frontdesk/CheckInBusinessFields";
import { DiscountFieldset, SettlementBillingFieldset } from "@/components/hms/frontdesk/CheckInDiscountSettlementFields";
import {
  DocumentationFieldset,
  GuestRemarksFieldset,
  ReleaseExtensionFieldset,
  TaxExemptionsFieldset,
} from "@/components/hms/frontdesk/CheckInMiscFields";
import type { BookingSource, MarketSegment } from "@/lib/hms/reservation-create-shared";
import { normaliseGuestTitle } from "@/lib/hms/guest-title";
import { CheckInPrimaryGuestFieldset } from "@/components/hms/frontdesk/CheckInPrimaryGuestFieldset";
import { CheckInGuardianFieldset, emptyGuardian, validateGuardian } from "@/components/hms/frontdesk/CheckInGuardianFieldset";
import { isMinorOn } from "@/lib/hms/guest-age";
import { DEFAULT_CHECKIN_RULES, fieldModeFor, isForeignGuest, missingMessage, missingRequired, type CheckInField, type CheckInRules } from "@/lib/hms/checkin-rules-shared";
import type { GuardianDetails } from "@/lib/hms/walk-in-check-in-payload";
import { CheckInRateSummaryCard } from "@/components/hms/frontdesk/CheckInRateSummaryCard";
import { CheckInDepositFieldset, depositFromForm } from "@/components/hms/frontdesk/CheckInDepositFieldset";
import { CheckInRegistrationComplianceFieldset } from "@/components/hms/frontdesk/CheckInRegistrationComplianceFieldset";
import { AdditionalGuestsFieldset, StayInformationFieldset } from "@/components/hms/frontdesk/CheckInStayInformationFields";
import {
  emptyAccompanyingAdult,
  emptyMinorGuest,
  validateAccompanyingAdult,
  validateMinorGuest,
} from "@/components/hms/frontdesk/WalkInGuestDetailFields";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RoomOrderPinPanel } from "@/components/hms/frontdesk/RoomOrderPinPanel";
import {
  CHECKIN_PAYMENT_EXTRA_KEYS,
  CheckInPaymentDialog,
  isPaymentDueRefusal,
  type CheckInPaymentRefusal,
} from "@/components/hms/frontdesk/CheckInPaymentDialog";
import { BedDouble, ClipboardList, UserRound, Wallet } from "lucide-react";
import { HmsAlert, HmsCard } from "@/components/hms/hms-ui";
import type { HmsMeaning } from "@/components/hms/meaning";
import type { HotelPricingSetup, HotelRoomTypeSetup } from "@/lib/hms/room-pricing";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { NATIONAL_ID_ID_EXPIRY_PLACEHOLDER, type AccompanyingAdultGuest, type MinorGuest } from "@/lib/hms/walk-in-check-in-payload";
import type { CheckInFormInitialData } from "@/lib/hms/check-in-form-initial-data";
import { toastError, toastInfo, toastSuccess } from "@/lib/app-toast";
import type { DiscountScope } from "@/lib/hms/walk-in-pricing";
import type { RateBook } from "@/lib/hms/rates/types";
import { stayRates } from "@/lib/hms/rates/stay-rates";
import {
  canAssignRoomUnit,
  resolveAssignableRoomCode,
  type CheckInRoomUnit,
} from "@/lib/hms/check-in-room-units";
import type { CheckInStaffOption } from "@/lib/hms/check-in-staff-options";
import {
  assertWithinRoomTypeOccupancy,
  calendarNightsBetween,
  computeWalkInRoomPricing,
  nightlyBarBeforeDiscount,
  totalHeadcount,
} from "@/lib/hms/walk-in-pricing";

type FrontDeskCheckInFormProps = {
  slug: string;
  roomTypes: HotelRoomTypeSetup[];
  roomUnits: CheckInRoomUnit[];
  checkInStaffOptions: CheckInStaffOption[];
  /** Logged-in user when they are a tenant member; used as default for "checked in by". */
  defaultCheckedInByUserId: string | null;
  defaultRoomCode?: string;
  pricing: HotelPricingSetup;
  /** Hotel checkout time default for the departure time field. */
  defaultDepartureTime: string;
  /**
   * "check_in" (default) completes a walk-in stay immediately — marks the room occupied and
   * posts folio charges. "reserve" only books the stay ahead of arrival (status "confirmed"):
   * no room-occupied side effect, no folio posting, no check-in staff attribution required.
   */
  mode?: "check_in" | "reserve";
  /** Pre-fills every field from an already-booked reservation — used when completing check-in
   * for an existing reservation instead of capturing a brand-new guest/stay from scratch. */
  initialData?: CheckInFormInitialData;
  /** When set, submitting completes check-in for this existing reservation (update) rather than
   * creating a new one. */
  existingReservationId?: string;
  /** Group the fields into their own cards. Defaults to on, except for "reserve", whose page wraps the form in a card. */
  cards?: boolean;
  /** The hotel's prices (rate plans, seasons, weekends). Without it every night is the room type's Settings rate. */
  rateBook?: RateBook;
  /** The hotel's check-in form rules: which guest details are required, optional or hidden. */
  checkInRules?: CheckInRules;
  /** The hotel's 2-letter country, to tell guests from abroad apart. */
  hotelCountry?: string;
};

/** Groups fields into meaning-coloured cards, or plain stacked sections when the page already supplies a card. */
function Group({
  cards,
  id,
  title,
  description,
  icon,
  meaning,
  children,
}: {
  cards: boolean;
  id: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  meaning: HmsMeaning;
  children: React.ReactNode;
}) {
  return cards ? (
    <HmsCard id={id} title={title} description={description} icon={icon} meaning={meaning}>
      <div className="space-y-8">{children}</div>
    </HmsCard>
  ) : (
    <div className="space-y-8">{children}</div>
  );
}

/** `YYYY-MM-DD` in the user's local calendar (not UTC). */
function localYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** `HH:mm` in 24h local time for `<input type="time" />`. */
function localHHmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function FrontDeskCheckInForm({
  slug,
  roomTypes,
  roomUnits,
  checkInStaffOptions,
  defaultCheckedInByUserId,
  defaultRoomCode,
  pricing,
  defaultDepartureTime,
  mode = "check_in",
  initialData,
  existingReservationId,
  cards,
  rateBook,
  checkInRules = DEFAULT_CHECKIN_RULES,
  hotelCountry = "NG",
}: FrontDeskCheckInFormProps) {
  const useCards = cards ?? mode !== "reserve";
  const router = useRouter();
  const searchParams = useSearchParams();
  const [assignedRoom, setAssignedRoom] = useState(() =>
    resolveAssignableRoomCode(initialData?.roomCode ?? searchParams.get("room") ?? defaultRoomCode, roomUnits),
  );

  const defaultType = roomTypes[0]?.id ?? "";

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** After check-in: the room-service PIN and "My stay" link, shown once before leaving the page. */
  const [roomOrderShown, setRoomOrderShown] = useState<{ reservationId: string; pin: string; linkToken: string | null; next: string } | null>(null);
  const [sendToRestaurant, setSendToRestaurant] = useState(false);
  const [discountCode, setDiscountCode] = useState(initialData?.discountCode ?? "");
  const [managerPin, setManagerPin] = useState("");
  const [roomNotReady, setRoomNotReady] = useState<{ message: string; payload: Record<string, unknown> } | null>(null);
  const [paymentDue, setPaymentDue] = useState<{ refusal: CheckInPaymentRefusal; payload: Record<string, unknown> } | null>(null);
  const [discountApprovedBy, setDiscountApprovedBy] = useState("");
  const [requestedRoom, setRequestedRoom] = useState(initialData?.requestedRoomCode ?? "");
  const [phone, setPhone] = useState<string | undefined>(initialData?.phone);
  const [primaryEmailInput, setPrimaryEmailInput] = useState(initialData?.email ?? "");
  const [roomTypeCode, setRoomTypeCode] = useState(initialData?.roomTypeCode || defaultType);
  const [arrivalDate, setArrivalDate] = useState(() => {
    if (initialData?.arrivalDate) return initialData.arrivalDate;
    const d = new Date();
    if (mode === "reserve") d.setDate(d.getDate() + 1);
    return localYmd(d);
  });
  const [departureDate, setDepartureDate] = useState(() => {
    if (initialData?.departureDate) return initialData.departureDate;
    const d = new Date();
    d.setDate(d.getDate() + (mode === "reserve" ? 2 : 1));
    return localYmd(d);
  });
  const [arrivalTime, setArrivalTime] = useState(() => initialData?.arrivalTime ?? localHHmm(new Date()));
  const [departureTime, setDepartureTime] = useState(initialData?.departureTime ?? defaultDepartureTime);
  /** String state so users can clear the field and type a new number (controlled number + `|| 1` forced "12" / blocked empty). */
  const [adultsInput, setAdultsInput] = useState(String(initialData?.adults ?? 1));
  const [childrenInput, setChildrenInput] = useState(String(initialData?.children ?? 0));
  const [infantsInput, setInfantsInput] = useState(String(initialData?.infants ?? 0));
  const [discountPercentInput, setDiscountPercentInput] = useState(
    initialData?.discountPercent ? String(initialData.discountPercent) : "",
  );
  const discountPercent = useMemo(() => {
    const t = discountPercentInput.trim().replace(",", ".");
    if (t === "" || t === ".") return 0;
    const n = Number.parseFloat(t);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  }, [discountPercentInput]);
  const [discountScope, setDiscountScope] = useState<DiscountScope>(initialData?.discountScope ?? "none");
  const [taxExemptVat, setTaxExemptVat] = useState(initialData?.taxExemptVat ?? false);
  const [taxExemptService, setTaxExemptService] = useState(initialData?.taxExemptServiceCharge ?? false);
  const [taxExemptState, setTaxExemptState] = useState(initialData?.taxExemptStateLevy ?? false);
  const [taxExemptStamp, setTaxExemptStamp] = useState(initialData?.taxExemptStampLevy ?? false);
  const [settlementMethod, setSettlementMethod] = useState<
    "cash" | "card" | "pos" | "split" | "direct_bill" | "partial_credit"
  >(() => {
    // Only cash, the card machine and company billing are offered now; older bookings saved with
    // card, split or part credit open on the nearest of those.
    const saved = initialData?.settlementMethod ?? "cash";
    if (saved === "card" || saved === "partial_credit") return "pos";
    if (saved === "split") return "cash";
    return saved;
  });
  const [guestTitle, setGuestTitle] = useState(initialData?.title ?? "");
  const [purposeOfVisit, setPurposeOfVisit] = useState<"leisure" | "business" | "transit">(
    initialData?.purposeOfVisit ?? "leisure",
  );
  const [idTypeField, setIdTypeField] = useState<"passport" | "national_id" | "drivers_license">(
    initialData?.idType ?? "national_id",
  );
  const [rateTypeField, setRateTypeField] = useState<"rack" | "corporate" | "walk_in_bar" | "promotional">(
    initialData?.rateType ?? "walk_in_bar",
  );
  const [marketSegmentField, setMarketSegmentField] = useState<MarketSegment>(initialData?.marketSegment ?? "transient");
  const [sourceField, setSourceField] = useState<BookingSource>(initialData?.source ?? (mode === "reserve" ? "phone" : "walk_in"));
  const [additionalAdults, setAdditionalAdults] = useState<AccompanyingAdultGuest[]>(
    initialData?.additionalAdults ?? [],
  );
  const [childGuests, setChildGuests] = useState<MinorGuest[]>(initialData?.childGuests ?? []);
  const [infantGuests, setInfantGuests] = useState<MinorGuest[]>(initialData?.infantGuests ?? []);
  const [primaryDob, setPrimaryDob] = useState(initialData?.dateOfBirth ?? "");
  const [nationalityField, setNationalityField] = useState(() => (initialData?.nationality?.trim() || hotelCountry || "NG").toUpperCase());
  const guestFromAbroad = isForeignGuest(nationalityField, hotelCountry);
  const modeOf = (f: CheckInField) => fieldModeFor(checkInRules, f, guestFromAbroad);
  const [guardian, setGuardian] = useState<GuardianDetails>(() => initialData?.guardian ?? emptyGuardian());
  // A main guest under 18 on the arrival day can't check in on their own.
  const primaryIsMinor = isMinorOn(primaryDob, arrivalDate);

  const selectedType = useMemo(() => roomTypes.find((t) => t.id === roomTypeCode), [roomTypes, roomTypeCode]);

  const assignedUnit = useMemo(() => {
    const code = assignedRoom.trim();
    if (!code) return undefined;
    return roomUnits.find((u) => u.roomCode === code);
  }, [assignedRoom, roomUnits]);

  const effectiveOccupancyRoomType = useMemo(() => {
    if (!selectedType) return undefined;
    const rtc = assignedUnit?.roomTypeCode?.trim();
    if (!assignedRoom.trim() || !rtc) return selectedType;
    const inv = roomTypes.find((t) => t.id === rtc);
    return inv ?? selectedType;
  }, [selectedType, assignedRoom, assignedUnit, roomTypes]);

  const maxGuestsPerField = effectiveOccupancyRoomType?.maxOccupancy ?? selectedType?.maxOccupancy ?? 20;

  const adults = useMemo(() => {
    const t = adultsInput.trim();
    if (t === "") return 1;
    const n = Number.parseInt(t, 10);
    if (!Number.isFinite(n)) return 1;
    return Math.min(maxGuestsPerField, Math.max(1, n));
  }, [adultsInput, maxGuestsPerField]);

  const children = useMemo(() => {
    const t = childrenInput.trim();
    if (t === "") return 0;
    const n = Number.parseInt(t, 10);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(20, n));
  }, [childrenInput]);

  const infants = useMemo(() => {
    const t = infantsInput.trim();
    if (t === "") return 0;
    const n = Number.parseInt(t, 10);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(20, n));
  }, [infantsInput]);

  useEffect(() => {
    const needed = Math.max(0, adults - 1);
    setAdditionalAdults((prev) => {
      if (prev.length === needed) return prev;
      if (prev.length < needed) {
        return [
          ...prev,
          ...Array.from({ length: needed - prev.length }, () => emptyAccompanyingAdult()),
        ];
      }
      return prev.slice(0, needed);
    });
  }, [adults]);

  useEffect(() => {
    setChildGuests((prev) => {
      if (prev.length === children) return prev;
      if (prev.length < children) {
        return [...prev, ...Array.from({ length: children - prev.length }, () => emptyMinorGuest())];
      }
      return prev.slice(0, children);
    });
  }, [children]);

  useEffect(() => {
    setInfantGuests((prev) => {
      if (prev.length === infants) return prev;
      if (prev.length < infants) {
        return [...prev, ...Array.from({ length: infants - prev.length }, () => emptyMinorGuest())];
      }
      return prev.slice(0, infants);
    });
  }, [infants]);

  const defaultCheckedInBySelect = useMemo(() => {
    if (defaultCheckedInByUserId && checkInStaffOptions.some((o) => o.userId === defaultCheckedInByUserId)) {
      return defaultCheckedInByUserId;
    }
    if (checkInStaffOptions.length === 1) return checkInStaffOptions[0]!.userId;
    return "";
  }, [checkInStaffOptions, defaultCheckedInByUserId]);

  const [checkedInByUserIdField, setCheckedInByUserIdField] = useState(defaultCheckedInBySelect);
  useEffect(() => {
    setCheckedInByUserIdField(defaultCheckedInBySelect);
  }, [defaultCheckedInBySelect]);

  useEffect(() => {
    if (roomTypes.length > 0 && !roomTypes.some((t) => t.id === roomTypeCode)) {
      setRoomTypeCode(roomTypes[0]!.id);
    }
  }, [roomTypeCode, roomTypes]);

  useEffect(() => {
    const fromUrl = (searchParams.get("room") ?? defaultRoomCode ?? "").trim();
    if (fromUrl) {
      setAssignedRoom(resolveAssignableRoomCode(fromUrl, roomUnits));
      return;
    }
    setAssignedRoom((prev) => {
      if (!prev) return "";
      const u = roomUnits.find((r) => r.roomCode === prev);
      if (!u || !canAssignRoomUnit(u.status)) return "";
      return prev;
    });
  }, [searchParams, defaultRoomCode, roomUnits]);

  /** Keep product room type aligned with an assigned physical key (server always uses inventory type for that room). */
  useEffect(() => {
    const code = assignedRoom.trim();
    if (!code) return;
    const u = roomUnits.find((r) => r.roomCode === code);
    const rtc = u?.roomTypeCode?.trim();
    if (!rtc || rtc === roomTypeCode) return;
    setRoomTypeCode(rtc);
  }, [assignedRoom, roomUnits, roomTypeCode]);

  /** Clear assignment when room type changes and the selected key is a different category. */
  useEffect(() => {
    const code = assignedRoom.trim();
    if (!code || !roomTypeCode) return;
    const u = roomUnits.find((r) => r.roomCode === code);
    if (u?.roomTypeCode && u.roomTypeCode !== roomTypeCode) {
      setAssignedRoom("");
    }
  }, [roomTypeCode, assignedRoom, roomUnits]);

  const nights = useMemo(
    () => calendarNightsBetween(arrivalDate, departureDate),
    [arrivalDate, departureDate],
  );

  // The price of each night from the hotel's rate book: the plan the booking was made on, or the
  // default plan. The server prices the same way, so the two agree.
  const nightlyBars = useMemo(() => {
    if (!selectedType || !rateBook) return undefined;
    const rates = stayRates(rateBook, {
      roomTypeCode: selectedType.id,
      arrivalDay: arrivalDate,
      departureDay: departureDate,
      adults,
      children,
      planCode: initialData?.ratePlanCode ?? null,
    });
    return rates && rates.bars.length === nights ? rates.bars : undefined;
  }, [selectedType, rateBook, arrivalDate, departureDate, adults, children, nights, initialData?.ratePlanCode]);

  const nightlyBar = useMemo(() => {
    if (!selectedType) return 0;
    if (nightlyBars) return Math.round((nightlyBars.reduce((s, b) => s + b, 0) / nightlyBars.length) * 100) / 100;
    return nightlyBarBeforeDiscount(selectedType, pricing, adults, children, infants);
  }, [selectedType, pricing, adults, children, infants, nightlyBars]);

  const occupancyCheck = useMemo(() => {
    if (!effectiveOccupancyRoomType) {
      return { ok: false as const, message: "Configure at least one room type in hotel settings." };
    }
    return assertWithinRoomTypeOccupancy(effectiveOccupancyRoomType, adults, children, infants);
  }, [effectiveOccupancyRoomType, adults, children, infants]);

  const roomTypePickerOptions = useMemo(() => {
    if (roomTypes.length === 0) {
      return [{ value: "", label: "Configure room types in hotel settings", disabled: true as const }];
    }
    return roomTypes.map((t) => ({
      value: t.id,
      label: t.name,
      description: `Max ${t.maxOccupancy} guest(s) · BAR ${formatPricingAmount(t.baseRate, pricing.currency)}/night`,
    }));
  }, [roomTypes, pricing.currency]);

  const pricingPreview = useMemo(() => {
    if (!selectedType || !occupancyCheck.ok) return null;
    return computeWalkInRoomPricing({
      roomType: selectedType,
      pricing,
      adults,
      children,
      infants,
      nights,
      discountPercent,
      discountScope,
      taxExemptions: {
        exemptVat: taxExemptVat,
        exemptServiceCharge: taxExemptService,
        exemptStateLevy: taxExemptState,
        exemptStampLevy: taxExemptStamp,
      },
      nightlyBars,
    });
  }, [
    nightlyBars,
    selectedType,
    pricing,
    adults,
    children,
    infants,
    nights,
    discountPercent,
    discountScope,
    taxExemptVat,
    taxExemptService,
    taxExemptState,
    taxExemptStamp,
    occupancyCheck,
  ]);

  const headcount = totalHeadcount(adults, children, infants);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setAdultsInput(String(adults));
    setChildrenInput(String(children));
    setInfantsInput(String(infants));

    const phoneE164 = modeOf("phone") === "hidden" ? "" : (phone?.trim() ?? "");
    if (phoneE164 && !isValidPhoneNumber(phoneE164)) {
      setError("Enter a valid phone number, including country code.");
      return;
    }

    if (!occupancyCheck.ok) {
      setError(occupancyCheck.message);
      return;
    }

    if (!selectedType) {
      setError("Select a valid room type.");
      return;
    }

    const form = new FormData(event.currentTarget);

    if (mode === "check_in" && !String(form.get("roomCode") ?? "").trim()) {
      setError("Assign a room before check-in.");
      return;
    }

    let checkedInByUserId: string | undefined;
    if (mode === "check_in") {
      checkedInByUserId = checkedInByUserIdField.trim();
      if (!checkedInByUserId || !checkInStaffOptions.some((o) => o.userId === checkedInByUserId)) {
        setError("Select the staff member who checked this guest in.");
        return;
      }
    }

    const title = normaliseGuestTitle(guestTitle);

    const idExpiryDate =
      idTypeField === "national_id"
        ? NATIONAL_ID_ID_EXPIRY_PLACEHOLDER
        : String(form.get("idExpiryDate") ?? "").trim();

    if (idTypeField !== "national_id" && idExpiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(idExpiryDate)) {
      setError("Enter the ID expiry date like 2030-01-31.");
      return;
    }

    // The hotel's check-in form rules: one message listing everything still missing. A booking made ahead
    // may leave these out; they are asked for when the guest arrives.
    if (mode === "check_in") {
      const missing = missingRequired(
        checkInRules,
        {
          phone: phoneE164,
          email: String(form.get("email") ?? "").trim(),
          address: String(form.get("address") ?? "").trim(),
          nationality: nationalityField,
          idType: idTypeField,
          idNumber: String(form.get("idNumber") ?? "").trim(),
          idExpiryDate: idTypeField === "national_id" ? "" : idExpiryDate,
        },
        { hotelCountry, channel: "desk" },
      );
      if (missing.length) {
        setError(missingMessage(missing));
        return;
      }
    }

    const primaryEmail = String(form.get("email") ?? "").trim();
    for (let i = 0; i < additionalAdults.length; i += 1) {
      const msg = validateAccompanyingAdult(additionalAdults[i], i + 2);
      if (msg) {
        setError(msg);
        return;
      }
    }
    for (let i = 0; i < childGuests.length; i += 1) {
      const msg = validateMinorGuest(childGuests[i], `Child ${i + 1}`);
      if (msg) {
        setError(msg);
        return;
      }
    }
    for (let i = 0; i < infantGuests.length; i += 1) {
      const msg = validateMinorGuest(infantGuests[i], `Infant ${i + 1}`);
      if (msg) {
        setError(msg);
        return;
      }
    }
    if (primaryIsMinor) {
      const msg = validateGuardian(guardian, arrivalDate);
      if (msg) {
        setError(msg);
        return;
      }
    }

    const payload = {
      slug,
      checkInNow: mode === "check_in",
      reservationId: existingReservationId,
      checkedInByUserId,
      title,
      firstName: String(form.get("firstName") ?? "").trim(),
      lastName: String(form.get("lastName") ?? "").trim(),
      phone: phoneE164,
      email: String(form.get("email") ?? "").trim(),
      address: String(form.get("address") ?? "").trim() || null,
      nationality: nationalityField.trim().toUpperCase().slice(0, 2),
      idType: idTypeField,
      idNumber: String(form.get("idNumber") ?? "").trim(),
      idExpiryDate,
      dateOfBirth: String(form.get("dateOfBirth") ?? ""),
      arrivalDate,
      arrivalTime,
      departureDate,
      departureTime,
      adults,
      children,
      infants,
      additionalAdults,
      childGuests,
      infantGuests,
      guardian: primaryIsMinor ? { ...guardian, phone: guardian.phone.trim() } : null,
      purposeOfVisit,
      roomTypeCode,
      roomCode: String(form.get("roomCode") ?? "").trim() || undefined,
      ratePerNightBar: nightlyBar,
      discountPercent,
      discountScope,
      taxExemptVat,
      taxExemptServiceCharge: taxExemptService,
      taxExemptStateLevy: taxExemptState,
      taxExemptStampLevy: taxExemptStamp,
      taxExemptionReason: String(form.get("taxExemptionReason") ?? "").trim() || null,
      taxExemptionDocRef: String(form.get("taxExemptionDocRef") ?? "").trim() || null,
      settlementMethod,
      settlementType: String(form.get("settlementType") ?? "").trim() || null,
      cardLast4: String(form.get("cardLast4") ?? "").trim() || null,
      cardExpiry: String(form.get("cardExpiry") ?? "").trim() || null,
      billToAccount: String(form.get("billToAccount") ?? "").trim() || null,
      poNumber: String(form.get("poNumber") ?? "").trim() || null,
      billToContactName: String(form.get("billToContactName") ?? "").trim() || null,
      billToContactPhone: String(form.get("billToContactPhone") ?? "").trim() || null,
      billToContactEmail: String(form.get("billToContactEmail") ?? "").trim() || null,
      preauthAmount: (() => {
        const v = String(form.get("preauthAmount") ?? "").trim();
        if (!v) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      })(),
      guestRemarksReservation: String(form.get("guestRemarksReservation") ?? "").trim() || null,
      guestRemarksCheckIn: String(form.get("guestRemarksCheckIn") ?? "").trim() || null,
      guestRemarksCheckOut: String(form.get("guestRemarksCheckOut") ?? "").trim() || null,
      guaranteeReleaseDate: (() => {
        const v = String(form.get("guaranteeReleaseDate") ?? "").trim();
        return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
      })(),
      minPaymentPerDayToExtend: (() => {
        const v = String(form.get("minPaymentPerDayToExtend") ?? "").trim();
        if (!v) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      })(),
      seasonCode: String(form.get("seasonCode") ?? "").trim() || null,
      rateType: rateTypeField,
      marketSegment: marketSegmentField,
      source: sourceField,
      bookingChannel: String(form.get("bookingChannel") ?? "").trim() || null,
      travelAgentId: String(form.get("travelAgentId") ?? "").trim() || null,
      travelAgentName: String(form.get("travelAgentName") ?? "").trim() || null,
      commissionPlan: String(form.get("commissionPlan") ?? "").trim() || null,
      commissionValue: (() => {
        const v = String(form.get("commissionValue") ?? "").trim();
        if (!v) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      })(),
      voucherNumber: String(form.get("voucherNumber") ?? "").trim() || null,
      showRateOnRegistrationCard: form.get("showRateOnRegistrationCard") === "on",
      generateBill: form.get("generateBill") === "on",
      rateOverridden: form.get("rateOverridden") === "on",
      rateOverrideReason: String(form.get("rateOverrideReason") ?? "").trim() || null,
      immigrationRegistrationRequired: form.get("immigrationRegistrationRequired") === "on",
      vipFlag: form.get("vipFlag") === "on",
      requestedRoomCode: requestedRoom.trim() || null,
      discountCode: discountCode || null,
      managerPin: managerPin.trim() || null,
      discountApprovedBy: managerPin.trim() && discountApprovedBy ? discountApprovedBy : null,
      // A deposit taken at the desk while checking in; recorded on the new bill.
      ...(mode === "check_in" && depositFromForm(form) ? { checkInPayment: depositFromForm(form) } : {}),
    };

    await sendCheckIn(payload);
  };

  // Sends the check-in. When the hotel's payment rule isn't met, the "Due before check-in" dialog opens and
  // sends the same check-in again with the payment taken or the approval.
  const sendCheckIn = async (payload: Record<string, unknown> & { guestRemarksCheckIn?: string | null }) => {
    setLoading(true);
    try {
      const res = await fetch("/api/hotel/frontdesk/check-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        code?: string;
        confirmationCode?: string;
        folioNumber?: string;
        registrationNumber?: string;
        warnings?: string[];
        reservationId?: string;
        roomOrderPin?: string;
        roomOrderLinkToken?: string;
      };
      if (!res.ok && isPaymentDueRefusal(data)) {
        setPaymentDue({ refusal: data, payload });
        return;
      }
      setPaymentDue(null);
      if (res.status === 409 && data.code === "room_not_ready") {
        setRoomNotReady({ message: data.error ?? "This room isn't clean yet.", payload });
        return;
      }
      if (!res.ok) {
        const msg = data.error ?? (mode === "reserve" ? "Could not create reservation." : "Check-in failed.");
        setError(msg);
        toastError(mode === "reserve" ? "Reservation failed" : "Check-in failed", msg);
        return;
      }
      // A requested room that is not free never blocks the booking; the desk is told instead.
      if (data.warnings?.length) toastInfo("Heads up", data.warnings.join(" "));
      // A kitchen-relevant check-in note goes to the restaurant as a guest service request for this stay.
      const noteForKitchen = payload.guestRemarksCheckIn?.trim();
      if (sendToRestaurant && noteForKitchen && data.reservationId) {
        try {
          const r = await fetch(`/api/hotel/frontdesk/arrivals/${data.reservationId}/requests`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ slug, requestType: "Check-in note for the kitchen", department: "food_beverage", notes: noteForKitchen.slice(0, 500) }),
          });
          if (r.ok) toastSuccess("Sent to the restaurant", "A guest service request was created for Food & beverage.");
          else toastError("Saved, but the note wasn't sent to the restaurant", "Add it from the guest's requests instead.");
        } catch {
          toastError("Saved, but the note wasn't sent to the restaurant", "Add it from the guest's requests instead.");
        }
      }
      if (mode === "reserve") {
        toastSuccess("Reservation created", data.confirmationCode ? `Ref ${data.confirmationCode}` : undefined);
        router.push(`/hms/${slug}/frontdesk?reserved=${encodeURIComponent(data.confirmationCode ?? "1")}`);
      } else {
        toastSuccess("Guest checked in", data.confirmationCode ? `Ref ${data.confirmationCode}` : undefined);
        const next = existingReservationId
          ? `/hms/${slug}/reservations?checkedIn=${encodeURIComponent(data.confirmationCode ?? "1")}`
          : `/hms/${slug}/frontdesk?checkedIn=${encodeURIComponent(data.confirmationCode ?? "1")}`;
        // The room-service PIN is shown only once, so stay here until the desk has seen it.
        if (data.roomOrderPin && data.reservationId) {
          setRoomOrderShown({ reservationId: data.reservationId, pin: data.roomOrderPin, linkToken: data.roomOrderLinkToken ?? null, next });
          return;
        }
        router.push(next);
      }
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
      toastError(mode === "reserve" ? "Reservation failed" : "Check-in failed", "Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };


  const fieldClass =
    "min-h-[88px] w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";

  return (
    <form onSubmit={handleSubmit} className="space-y-6" aria-describedby={error ? "check-in-form-error" : undefined}>
      <div id="check-in-form-error">{error ? <HmsAlert message={error} /> : null}</div>

      <div className="lg:grid lg:grid-cols-[1fr_min(100%,380px)] lg:items-start lg:gap-8">
        <div className={useCards ? "space-y-6" : "space-y-8"}>
          <Group
            cards={useCards}
            id="check-in-guest"
            title="Guest details"
            description="Who is staying, how to reach them and the ID they showed."
            icon={UserRound}
            meaning="guests"
          >
          <CheckInPrimaryGuestFieldset
            guestTitle={guestTitle}
            setGuestTitle={setGuestTitle}
            purposeOfVisit={purposeOfVisit}
            setPurposeOfVisit={setPurposeOfVisit}
            firstName={initialData?.firstName}
            lastName={initialData?.lastName}
            phone={phone}
            setPhone={setPhone}
            primaryEmailInput={primaryEmailInput}
            setPrimaryEmailInput={setPrimaryEmailInput}
            nationality={nationalityField}
            onNationalityChange={(c) => setNationalityField(c.toUpperCase())}
            address={initialData?.address}
            modeOf={modeOf}
            idType={idTypeField}
            setIdType={setIdTypeField}
            idNumber={initialData?.idNumber}
            idExpiryDate={initialData?.idExpiryDate}
            dateOfBirth={initialData?.dateOfBirth}
            onDateOfBirthChange={setPrimaryDob}
          />
          {primaryIsMinor ? <CheckInGuardianFieldset value={guardian} onChange={setGuardian} /> : null}
          </Group>

          <Group
            cards={useCards}
            id="check-in-stay"
            title="Stay and room"
            description="When they arrive and leave, how many people, and which room."
            icon={BedDouble}
            meaning="rooms"
          >
          <StayInformationFieldset
            arrivalDate={arrivalDate}
            setArrivalDate={setArrivalDate}
            arrivalTime={arrivalTime}
            setArrivalTime={setArrivalTime}
            departureDate={departureDate}
            setDepartureDate={setDepartureDate}
            departureTime={departureTime}
            setDepartureTime={setDepartureTime}
            nights={nights}
            roomTypeCode={roomTypeCode}
            setRoomTypeCode={setRoomTypeCode}
            roomTypes={roomTypes}
            roomTypePickerOptions={roomTypePickerOptions}
            selectedType={selectedType}
            effectiveOccupancyMax={effectiveOccupancyRoomType?.maxOccupancy}
            headcount={headcount}
            occupancyCheck={occupancyCheck}
            roomUnits={roomUnits}
            assignedRoom={assignedRoom}
            setAssignedRoom={setAssignedRoom}
            roomRequired={mode === "check_in"}
            requestedRoom={requestedRoom}
            setRequestedRoom={setRequestedRoom}
            adultsInput={adultsInput}
            setAdultsInput={setAdultsInput}
            adults={adults}
            childrenInput={childrenInput}
            setChildrenInput={setChildrenInput}
            childrenCount={children}
            infantsInput={infantsInput}
            setInfantsInput={setInfantsInput}
            infants={infants}
          />

          <AdditionalGuestsFieldset
            additionalAdults={additionalAdults}
            setAdditionalAdults={setAdditionalAdults}
            childGuests={childGuests}
            setChildGuests={setChildGuests}
            infantGuests={infantGuests}
            setInfantGuests={setInfantGuests}
            phone={phone}
            primaryEmailInput={primaryEmailInput}
          />
          </Group>

          <Group
            cards={useCards}
            id="check-in-rate"
            title="Rate, discount and payment"
            description="The rate to charge, any discount or tax exemption, and how the bill will be paid."
            icon={Wallet}
            meaning="money"
          >
          <SeasonRateTypeFieldset
            seasonCode={initialData?.seasonCode}
            rateType={rateTypeField}
            setRateType={setRateTypeField}
          />

          <DiscountFieldset
            slug={slug}
            appliedCode={discountCode}
            setAppliedCode={setDiscountCode}
            managerPin={managerPin}
            setManagerPin={setManagerPin}
            approvedBy={discountApprovedBy}
            setApprovedBy={setDiscountApprovedBy}
            discountPercentInput={discountPercentInput}
            setDiscountPercentInput={setDiscountPercentInput}
            discountScope={discountScope}
            setDiscountScope={setDiscountScope}
          />

          <TaxExemptionsFieldset
            taxExemptVat={taxExemptVat}
            setTaxExemptVat={setTaxExemptVat}
            taxExemptService={taxExemptService}
            setTaxExemptService={setTaxExemptService}
            taxExemptState={taxExemptState}
            setTaxExemptState={setTaxExemptState}
            taxExemptStamp={taxExemptStamp}
            setTaxExemptStamp={setTaxExemptStamp}
            taxExemptionReason={initialData?.taxExemptionReason}
            taxExemptionDocRef={initialData?.taxExemptionDocRef}
            fieldClass={fieldClass}
          />

          <SettlementBillingFieldset
            settlementMethod={settlementMethod}
            setSettlementMethod={setSettlementMethod}
            settlementType={initialData?.settlementType}
            billToAccount={initialData?.billToAccount}
            poNumber={initialData?.poNumber}
            billToContactName={initialData?.billToContactName}
            billToContactPhone={initialData?.billToContactPhone}
            billToContactEmail={initialData?.billToContactEmail}
          />

          {mode === "check_in" ? <CheckInDepositFieldset slug={slug} currency={pricing.currency} /> : null}

          <ReleaseExtensionFieldset
            currency={pricing.currency}
            guaranteeReleaseDate={initialData?.guaranteeReleaseDate}
            minPaymentPerDayToExtend={initialData?.minPaymentPerDayToExtend}
          />
          </Group>

          <Group
            cards={useCards}
            id="check-in-notes"
            title="Notes, booking source and paperwork"
            description="Remarks for the team, where the booking came from, and registration details."
            icon={ClipboardList}
            meaning="neutral"
          >
          <GuestRemarksFieldset
            sendToRestaurant={sendToRestaurant}
            setSendToRestaurant={setSendToRestaurant}
            fieldClass={fieldClass}
            guestRemarksReservation={initialData?.guestRemarksReservation}
            guestRemarksCheckIn={initialData?.guestRemarksCheckIn}
            guestRemarksCheckOut={initialData?.guestRemarksCheckOut}
          />

          <BusinessSourceFieldset
            marketSegment={marketSegmentField}
            setMarketSegment={setMarketSegmentField}
            source={sourceField}
            setSource={setSourceField}
            bookingChannel={initialData?.bookingChannel}
            slug={slug}
            travelAgentId={initialData?.travelAgentId}
          />

          <DocumentationFieldset voucherNumber={initialData?.voucherNumber} />

          <CheckInRegistrationComplianceFieldset
            showRateOnRegistrationCard={initialData?.showRateOnRegistrationCard}
            generateBill={initialData?.generateBill}
            rateOverridden={initialData?.rateOverridden}
            rateOverrideReason={initialData?.rateOverrideReason}
            immigrationRegistrationRequired={initialData?.immigrationRegistrationRequired}
            vipFlag={initialData?.vipFlag}
          />
          </Group>
        </div>

        <CheckInRateSummaryCard nightlyBar={nightlyBar} nights={nights} pricing={pricing} pricingPreview={pricingPreview} />
      </div>

      {mode === "check_in" && (
        <fieldset className="space-y-3 rounded-2xl bg-indigo-50 px-4 py-4 sm:px-5">
          <legend className="sr-only">Who checked the guest in</legend>
          <p aria-hidden className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
            <span>Who checked the guest in</span>
            <CheckInFieldInfo
              label="Checked in by"
              text="Records which member of the team welcomed this guest. It's always the account you're signed in with."
            />
          </p>
          {checkInStaffOptions.length === 0 ? (
            <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Your account isn&apos;t linked to this hotel yet. Ask an administrator to add you in Settings, under
              access, then you can complete check-in.
            </p>
          ) : (
            <div className="space-y-2">
              <CheckInFieldLabelRow
                htmlFor="checkedInByUserId"
                helpTitle="Staff who checked the guest in"
                helpText="Recorded automatically as the account you are signed in with."
              >
                Checked in by <span className="text-rose-600">*</span>
              </CheckInFieldLabelRow>
              <p
                id="checkedInByUserId"
                className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-900"
              >
                {checkInStaffOptions[0]!.displayName}
              </p>
            </div>
          )}
        </fieldset>
      )}

      <div className={`flex flex-wrap gap-3 ${useCards ? "pt-2" : "border-t border-slate-100 pt-6"}`}>
        <Button
          type="submit"
          size="lg"
          disabled={loading || !occupancyCheck.ok || (mode === "check_in" && checkInStaffOptions.length === 0)}
          className="rounded-xl px-8 font-semibold"
        >
          {mode === "reserve"
            ? loading
              ? "Creating reservation…"
              : "Create reservation"
            : loading
              ? "Checking in…"
              : "Complete check-in"}
        </Button>
        <Button type="button" variant="outline" size="lg" className="rounded-xl" onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
      <Dialog
        open={roomOrderShown !== null}
        onOpenChange={(open) => {
          if (open || !roomOrderShown) return;
          const next = roomOrderShown.next;
          setRoomOrderShown(null);
          router.push(next);
          router.refresh();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="font-heading">Guest checked in</DialogTitle>
            <DialogDescription>Give the guest their room service PIN before you close this.</DialogDescription>
          </DialogHeader>
          {roomOrderShown ? (
            <RoomOrderPinPanel slug={slug} reservationId={roomOrderShown.reservationId} pin={roomOrderShown.pin} linkToken={roomOrderShown.linkToken} />
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" className="rounded-xl">
                Done
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={roomNotReady !== null} onOpenChange={(open) => (open ? undefined : setRoomNotReady(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-heading">This room isn&apos;t ready</AlertDialogTitle>
            <AlertDialogDescription>{roomNotReady?.message} Check the guest in anyway, or go back and choose another room.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Choose another room</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (roomNotReady) void sendCheckIn({ ...roomNotReady.payload, confirmDirtyRoom: true });
              }}
            >
              Check in anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CheckInPaymentDialog
        slug={slug}
        refusal={paymentDue?.refusal ?? null}
        busy={loading}
        onCancel={() => setPaymentDue(null)}
        onSubmit={(extra) => {
          if (!paymentDue) return;
          const base = { ...paymentDue.payload };
          for (const k of CHECKIN_PAYMENT_EXTRA_KEYS) delete base[k];
          void sendCheckIn({ ...base, ...extra });
        }}
      />
    </form>
  );
}
