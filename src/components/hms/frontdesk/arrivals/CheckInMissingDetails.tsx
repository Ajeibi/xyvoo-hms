"use client";

import { HmsField, hmsInput } from "@/components/hms/hms-ui";
import { NationalitySelect } from "@/components/hms/frontdesk/NationalitySelect";
import { CHECKIN_FIELD_LABELS, type CheckInField } from "@/lib/hms/checkin-rules-shared";
import type { MissingGuestDetails } from "@/lib/hms/useReservationCheckIn";

/**
 * The guest details this hotel needs before check-in that the booking did not have (Settings > Check-in &
 * payment rules). Shown on the first step of checking a booked guest in; nothing shows when none are missing.
 */
export function CheckInMissingDetails({
  missing,
  value,
  onChange,
}: {
  missing: CheckInField[];
  value: MissingGuestDetails;
  onChange: (next: MissingGuestDetails) => void;
}) {
  if (!missing.length) return null;
  const set = (patch: Partial<MissingGuestDetails>) => onChange({ ...value, ...patch });
  const wantsId = missing.includes("idNumber") || missing.includes("idExpiry");
  const idType = value.idType ?? "passport";

  return (
    <fieldset className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">Details needed before check-in</legend>
      <p className="text-sm text-slate-700">
        This hotel asks for {missing.map((f) => CHECKIN_FIELD_LABELS[f].replace(/^(?!ID)\w/, (c) => c.toLowerCase())).join(", ")}. The booking
        does not have {missing.length === 1 ? "it" : "them"} yet: take {missing.length === 1 ? "it" : "them"} from the guest.
      </p>
      {missing.includes("phone") ? (
        <HmsField id="ci-missing-phone" label="Phone number">
          <input id="ci-missing-phone" type="tel" className={hmsInput} value={value.phone ?? ""} onChange={(e) => set({ phone: e.target.value })} placeholder="+234…" autoComplete="off" />
        </HmsField>
      ) : null}
      {missing.includes("email") ? (
        <HmsField id="ci-missing-email" label="Email address">
          <input id="ci-missing-email" type="email" className={hmsInput} value={value.email ?? ""} onChange={(e) => set({ email: e.target.value })} autoComplete="off" />
        </HmsField>
      ) : null}
      {missing.includes("address") ? (
        <HmsField id="ci-missing-address" label="Home address">
          <input id="ci-missing-address" className={hmsInput} value={value.address ?? ""} maxLength={240} onChange={(e) => set({ address: e.target.value })} autoComplete="off" />
        </HmsField>
      ) : null}
      {missing.includes("nationality") ? (
        <HmsField id="ci-missing-nationality" label="Nationality">
          <NationalitySelect id="ci-missing-nationality" value={value.nationality || "NG"} onChange={(c) => set({ nationality: c })} />
        </HmsField>
      ) : null}
      {wantsId ? (
        <>
          <HmsField id="ci-missing-idtype" label="ID type">
            <select
              id="ci-missing-idtype"
              className={hmsInput}
              value={idType}
              onChange={(e) => set({ idType: e.target.value as MissingGuestDetails["idType"] })}
            >
              <option value="passport">Passport</option>
              <option value="national_id">National ID</option>
              <option value="drivers_license">Driver&apos;s licence</option>
            </select>
          </HmsField>
          {missing.includes("idNumber") ? (
            <HmsField id="ci-missing-idnumber" label="ID number">
              <input id="ci-missing-idnumber" className={hmsInput} value={value.idNumber ?? ""} maxLength={60} onChange={(e) => set({ idNumber: e.target.value })} autoComplete="off" />
            </HmsField>
          ) : null}
          {missing.includes("idExpiry") && idType !== "national_id" ? (
            <HmsField id="ci-missing-idexpiry" label="ID expiry date">
              <input id="ci-missing-idexpiry" type="date" className={hmsInput} value={value.idExpiryDate ?? ""} onChange={(e) => set({ idExpiryDate: e.target.value })} />
            </HmsField>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}
