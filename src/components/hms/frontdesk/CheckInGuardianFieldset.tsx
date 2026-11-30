"use client";

import { isValidPhoneNumber } from "react-phone-number-input";
import { ShieldAlert } from "lucide-react";
import { FrontDeskPopoverSelect } from "@/components/hms/frontdesk/FrontDeskPopoverSelect";
import { CheckInFieldLabelRow } from "@/components/hms/frontdesk/CheckInFieldInfo";
import { WalkInAccompanyingAdultCard, emptyAccompanyingAdult, validateAccompanyingAdult } from "@/components/hms/frontdesk/WalkInGuestDetailFields";
import { ADULT_AGE, GUARDIAN_RELATIONSHIPS, GUARDIAN_RELATIONSHIP_LABELS, isMinorOn } from "@/lib/hms/guest-age";
import type { GuardianDetails } from "@/lib/hms/walk-in-check-in-payload";

export function emptyGuardian(): GuardianDetails {
  return { ...emptyAccompanyingAdult(), relationship: "parent", phone: "" };
}

/** What is wrong with the guardian's details, or null when they can be saved. */
export function validateGuardian(guardian: GuardianDetails, arrivalDate: string): string | null {
  const base = validateAccompanyingAdult(guardian, 0);
  if (base) return base.replace(/^Guest 0:/, "Parent or guardian:");
  if (!guardian.phone.trim() || !isValidPhoneNumber(guardian.phone.trim())) {
    return "Parent or guardian: enter a phone number the hotel can reach them on.";
  }
  if (isMinorOn(guardian.dateOfBirth, arrivalDate)) {
    return `Parent or guardian: they must be ${ADULT_AGE} or older.`;
  }
  return null;
}

/**
 * Shown when the main guest is under 18. A minor can't check in on their own, so the desk takes the
 * details of the parent or guardian responsible for them; these are saved with the stay.
 */
export function CheckInGuardianFieldset({
  value,
  onChange,
}: {
  value: GuardianDetails;
  onChange: (next: GuardianDetails) => void;
}) {
  return (
    <fieldset className="space-y-3" aria-labelledby="guardian-heading">
      <div role="status" className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <p>
          <strong id="guardian-heading">This guest is under {ADULT_AGE}.</strong>{" "}A minor can&apos;t check in on their own. Enter the
          details of the parent or guardian responsible for them, and check their ID.
        </p>
      </div>
      <WalkInAccompanyingAdultCard
        guestNumber={0}
        idPrefix="guardian"
        heading="Parent or guardian"
        phoneRequired
        value={value}
        onChange={(next) => onChange({ ...value, ...next, phone: next.phone ?? "" })}
        primaryPhone=""
        primaryEmail=""
      >
        <div className="mb-4 space-y-2 sm:max-w-[50%] sm:pr-2">
          <CheckInFieldLabelRow
            htmlFor="guardian-relationship"
            required
            helpTitle="Relationship"
            helpText="How this adult is related to the guest: their parent, or a legal guardian."
          >
            Relationship to the guest
          </CheckInFieldLabelRow>
          <FrontDeskPopoverSelect
            id="guardian-relationship"
            value={value.relationship}
            onChange={(v) => onChange({ ...value, relationship: v as GuardianDetails["relationship"] })}
            options={GUARDIAN_RELATIONSHIPS.map((r) => ({ value: r, label: GUARDIAN_RELATIONSHIP_LABELS[r] }))}
          />
        </div>
      </WalkInAccompanyingAdultCard>
    </fieldset>
  );
}
