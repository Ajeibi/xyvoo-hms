"use client";

import type { Value as PhoneInputValue } from "react-phone-number-input";
import PhoneInput from "react-phone-number-input";
import { CheckInFieldInfo, CheckInFieldLabelRow } from "@/components/hms/frontdesk/CheckInFieldInfo";
import { FrontDeskPopoverSelect } from "@/components/hms/frontdesk/FrontDeskPopoverSelect";
import { NationalitySelect } from "@/components/hms/frontdesk/NationalitySelect";
import { GuestTitleField } from "@/components/hms/frontdesk/GuestTitleField";
import { Input } from "@/components/ui/input";
import type { CheckInField, FieldMode } from "@/lib/hms/checkin-rules-shared";

type PurposeOfVisit = "leisure" | "business" | "transit";
type IdType = "passport" | "national_id" | "drivers_license";

/**
 * The main guest's details. Which of phone, email, address, nationality and ID the desk must fill in is the
 * hotel's choice (Settings > Check-in & payment rules): `modeOf` says required, optional or hidden per field.
 */
export function CheckInPrimaryGuestFieldset({
  guestTitle,
  setGuestTitle,
  purposeOfVisit,
  setPurposeOfVisit,
  firstName,
  lastName,
  phone,
  setPhone,
  primaryEmailInput,
  setPrimaryEmailInput,
  nationality,
  onNationalityChange,
  idType,
  setIdType,
  idNumber,
  idExpiryDate,
  dateOfBirth,
  onDateOfBirthChange,
  address,
  modeOf = defaultModeOf,
}: {
  guestTitle: string;
  setGuestTitle: (v: string) => void;
  purposeOfVisit: PurposeOfVisit;
  setPurposeOfVisit: (v: PurposeOfVisit) => void;
  firstName?: string;
  lastName?: string;
  phone: string | undefined;
  setPhone: (v: PhoneInputValue | undefined) => void;
  primaryEmailInput: string;
  setPrimaryEmailInput: (v: string) => void;
  nationality?: string;
  idType: IdType;
  setIdType: (v: IdType) => void;
  idNumber?: string;
  idExpiryDate?: string;
  dateOfBirth?: string;
  /** Told whenever the date of birth changes, so the form can ask for a guardian for a minor. */
  onDateOfBirthChange?: (v: string) => void;
  /** Told when the nationality changes: a guest from abroad may have more to fill in. */
  onNationalityChange?: (code: string) => void;
  address?: string | null;
  /** The hotel's rule for each field, for this guest. */
  modeOf?: (field: CheckInField) => FieldMode;
}) {
  const shown = (f: CheckInField) => modeOf(f) !== "hidden";
  const req = (f: CheckInField) => modeOf(f) === "required";
  return (
    <fieldset className="space-y-4">
      <legend className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
        <span>Main guest</span>
        <CheckInFieldInfo
          label="Primary guest"
          text="Lead guest on the folio and registration. When more than one person is staying, complete each guest’s section below after setting adults, children, and infants."
        />
      </legend>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="title"
            helpTitle="Title"
            helpText="Salutation for registration cards, folio, and formal correspondence (Mr, Mrs, Miss, Dr, etc.). Choose Other to type a title that is not listed. Optional."
          >
            Title
          </CheckInFieldLabelRow>
          <GuestTitleField id="title" value={guestTitle} onChange={(t) => setGuestTitle(t ?? "")} />
        </div>
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="purposeOfVisit"
            helpTitle="Purpose of visit"
            helpText="Leisure, business, or transit. Used for management reports and can influence how the stay is coded in analytics."
          >
            Purpose of visit
          </CheckInFieldLabelRow>
          <FrontDeskPopoverSelect
            id="purposeOfVisit"
            value={purposeOfVisit}
            onChange={(v) => setPurposeOfVisit(v as PurposeOfVisit)}
            placeholder="Select purpose…"
            options={[
              { value: "leisure", label: "Leisure" },
              { value: "business", label: "Business" },
              { value: "transit", label: "Transit" },
            ]}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="firstName" className="text-sm font-medium text-slate-700">
            First name <span className="text-rose-600">*</span>
          </label>
          <Input id="firstName" name="firstName" required defaultValue={firstName} className="h-10 rounded-xl" />
        </div>
        <div className="space-y-2">
          <label htmlFor="lastName" className="text-sm font-medium text-slate-700">
            Last name <span className="text-rose-600">*</span>
          </label>
          <Input id="lastName" name="lastName" required defaultValue={lastName} className="h-10 rounded-xl" />
        </div>
        {shown("phone") ? (
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="phone"
            required={req("phone")}
            helpTitle="Phone"
            helpText="Guest phone in international (E.164) format with country code. Used for contact, optional SMS/WhatsApp, and folio notices."
          >
            Phone
          </CheckInFieldLabelRow>
          <PhoneInput
            id="phone"
            international
            defaultCountry="NG"
            value={phone}
            onChange={setPhone}
            placeholder="Phone number"
            className="phone-input-wrapper !rounded-xl"
            style={{ ["--PhoneInputCountryFlag-height" as string]: "1.1em" }}
            aria-required={req("phone")}
            aria-describedby="phone-hint"
          />
          <p id="phone-hint" className="text-xs text-slate-600">Include the country code, for example +234.</p>
        </div>
        ) : null}
        {shown("email") ? (
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="email"
            required={req("email")}
            helpTitle="Email"
            helpText="Primary email for confirmations, e-folio, and guest communications. Must be reachable for this stay."
          >
            Email
          </CheckInFieldLabelRow>
          <Input
            id="email"
            name="email"
            type="email"
            required={req("email")}
            value={primaryEmailInput}
            onChange={(e) => setPrimaryEmailInput(e.target.value)}
            className="h-10 rounded-xl"
          />
        </div>
        ) : null}
        {shown("address") ? (
          <div className="space-y-2 sm:col-span-2">
            <CheckInFieldLabelRow htmlFor="address" required={req("address")} helpTitle="Home address" helpText="Where the guest lives, for the hotel's guest register.">
              Home address
            </CheckInFieldLabelRow>
            <Input id="address" name="address" required={req("address")} defaultValue={address ?? undefined} maxLength={240} className="h-10 rounded-xl" />
          </div>
        ) : null}
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="nationality"
            required={req("nationality")}
            helpTitle="Nationality"
            helpText="Guest's country. Search by name. Saved as the two-letter ISO code (e.g. NG). Used for guest statistics, immigration-related flags, and reporting."
          >
            Nationality
          </CheckInFieldLabelRow>
          <NationalitySelect id="nationality" name="nationality" defaultValue={nationality || "NG"} onChange={onNationalityChange} />
        </div>
        {shown("idNumber") ? (
        <>
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="idType"
            helpTitle="ID type"
            helpText="Official ID category presented at check-in. National ID has no expiry in this form; passport and driver’s license require an expiry date."
          >
            ID type
          </CheckInFieldLabelRow>
          <FrontDeskPopoverSelect
            id="idType"
            value={idType}
            onChange={(v) => setIdType(v as IdType)}
            placeholder="Select ID type…"
            options={[
              { value: "national_id", label: "National ID" },
              { value: "passport", label: "Passport" },
              { value: "drivers_license", label: "Driver's license" },
            ]}
          />
        </div>
        <div className="space-y-2">
          <CheckInFieldLabelRow
            htmlFor="idNumber"
            required={req("idNumber")}
            helpTitle="ID number"
            helpText="Number on the guest’s ID document. Used for registration and audit; must match the document shown."
          >
            ID number
          </CheckInFieldLabelRow>
          <Input id="idNumber" name="idNumber" required={req("idNumber")} defaultValue={idNumber} className="h-10 rounded-xl" />
        </div>
        </>
        ) : null}
        {idType !== "national_id" && shown("idNumber") && shown("idExpiry") ? (
          <div className="space-y-2">
            <CheckInFieldLabelRow
              htmlFor="idExpiryDate"
              required={req("idExpiry")}
              helpTitle="ID expiry"
              helpText="Expiry date of the ID. The property may refuse check-in if the document is expired per your policy."
            >
              ID expiry
            </CheckInFieldLabelRow>
            <Input
              id="idExpiryDate"
              name="idExpiryDate"
              type="date"
              required={req("idExpiry")}
              defaultValue={idExpiryDate || undefined}
              className="h-10 rounded-xl"
            />
          </div>
        ) : null}
        <div className="space-y-2 sm:col-span-2">
          <CheckInFieldLabelRow
            htmlFor="dateOfBirth"
            required
            helpTitle="Date of birth"
            helpText="Guest date of birth for registration, age-restricted rates if any, and compliance. Must match ID where applicable."
          >
            Date of birth
          </CheckInFieldLabelRow>
          <Input
            id="dateOfBirth"
            name="dateOfBirth"
            type="date"
            required
            defaultValue={dateOfBirth}
            onChange={(e) => onDateOfBirthChange?.(e.target.value)}
            className="h-10 rounded-xl"
          />
        </div>
      </div>
    </fieldset>
  );
}

/** Before the hotel's rules are loaded: as the desk always was, nationality and ID required. */
function defaultModeOf(field: CheckInField): FieldMode {
  return field === "nationality" || field === "idNumber" || field === "idExpiry" ? "required" : "optional";
}
