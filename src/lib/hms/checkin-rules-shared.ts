/*
 * The hotel's check-in form rules (docs/HMS_CHECKIN_PAYMENTS_PLAN.md, CP-1). Safe for the browser and the server.
 * Each field is required, optional or hidden. Some fields can also be required only for guests from another
 * country. Guest name, room and dates are always required and can't be changed. Date of birth is always
 * asked too: the under-18 and guardian rule needs it.
 */

import type { IdPolicy } from "@/lib/hms/online-checkin-shared";

export const CHECKIN_FIELDS = ["phone", "email", "address", "nationality", "idNumber", "idExpiry", "idPhoto"] as const;
export type CheckInField = (typeof CHECKIN_FIELDS)[number];

export const FIELD_MODES = ["required", "optional", "hidden"] as const;
export type FieldMode = (typeof FIELD_MODES)[number];

export const FIELD_MODE_LABELS: Record<FieldMode, string> = { required: "Required", optional: "Optional", hidden: "Hidden" };

export const CHECKIN_FIELD_LABELS: Record<CheckInField, string> = {
  phone: "Phone number",
  email: "Email address",
  address: "Home address",
  nationality: "Nationality",
  idNumber: "ID type and number",
  idExpiry: "ID expiry date",
  idPhoto: "ID photo",
};

/** One plain line per field for the admin screen. */
export const CHECKIN_FIELD_HELP: Record<CheckInField, string> = {
  phone: "How the desk reaches the guest during the stay.",
  email: "For the bill and receipts by email.",
  address: "Where the guest lives. Some hotels keep it for their guest register.",
  nationality: "Tells guests from another country apart, so the extra rule below can apply. It can't be hidden.",
  idNumber: "The passport, national ID or driver's licence number.",
  idExpiry: "Only asked for IDs that expire. A national ID has no expiry, so it is never asked for one.",
  idPhoto: "A photo of the ID, added by the guest when they check in online. At the desk, staff see the ID itself.",
};

/** Always required, never changed by the hotel. */
export const LOCKED_FIELDS: { label: string; why: string }[] = [
  { label: "Guest name", why: "Every stay needs a name." },
  { label: "Room", why: "The guest has to be in a room." },
  { label: "Arrival and departure dates", why: "The stay needs its dates." },
  { label: "Date of birth", why: "Needed to know if the guest is under 18, who must check in with a parent or guardian." },
];

/** Fields a hotel can't hide. */
export const NOT_HIDEABLE: readonly CheckInField[] = ["nationality"];

/** Where a check-in happens. Each place only checks the fields it can ask for. */
export type CheckInChannel = "desk" | "online";

/** What each place can capture. The desk sees the ID itself, so it never asks for a photo of it. */
export const CHANNEL_FIELDS: Record<CheckInChannel, readonly CheckInField[]> = {
  desk: ["phone", "email", "address", "nationality", "idNumber", "idExpiry"],
  online: ["phone", "email", "nationality", "idPhoto"],
};

export type CheckInRules = { fields: Record<CheckInField, FieldMode>; foreignRequired: CheckInField[] };

/** As today: nationality, ID number and ID expiry required, the rest optional; guests from abroad add an ID photo. */
export const DEFAULT_CHECKIN_RULES: CheckInRules = rulesFromIdPolicy("foreign");

/** The rules a hotel had before it had any: built from its online check-in ID policy. */
export function rulesFromIdPolicy(policy: IdPolicy): CheckInRules {
  return {
    fields: {
      phone: "optional",
      email: "optional",
      address: "optional",
      nationality: "required",
      idNumber: "required",
      idExpiry: "required",
      idPhoto: policy === "all" ? "required" : "optional",
    },
    foreignRequired: policy === "foreign" ? ["idNumber", "idPhoto"] : ["idNumber"],
  };
}

const isField = (v: unknown): v is CheckInField => typeof v === "string" && (CHECKIN_FIELDS as readonly string[]).includes(v);
const isMode = (v: unknown): v is FieldMode => typeof v === "string" && (FIELD_MODES as readonly string[]).includes(v);

/** Reads stored rules safely. Anything missing or unknown keeps the fallback's value. */
export function normalizeCheckInRules(fields: unknown, foreignRequired: unknown, fallback: CheckInRules = DEFAULT_CHECKIN_RULES): CheckInRules {
  const out: Record<CheckInField, FieldMode> = { ...fallback.fields };
  if (fields && typeof fields === "object" && !Array.isArray(fields)) {
    for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
      if (isField(k) && isMode(v)) out[k] = v;
    }
  }
  for (const f of NOT_HIDEABLE) if (out[f] === "hidden") out[f] = "optional";
  const foreign = Array.isArray(foreignRequired) ? [...new Set(foreignRequired.filter(isField))] : [...fallback.foreignRequired];
  return { fields: out, foreignRequired: CHECKIN_FIELDS.filter((f) => foreign.includes(f)) };
}

/** A guest from another country. Not knowing where they are from counts as foreign, as online check-in always did. */
export function isForeignGuest(nationality: string | null | undefined, hotelCountry: string | null | undefined): boolean {
  const g = (nationality ?? "").trim().toUpperCase();
  const h = (hotelCountry ?? "").trim().toUpperCase();
  if (g.length !== 2) return true;
  if (h.length !== 2) return false;
  return g !== h;
}

/** How one field behaves for this guest: the base rule, raised to required for a guest from abroad. */
export function fieldModeFor(rules: CheckInRules, field: CheckInField, foreign: boolean): FieldMode {
  if (foreign && rules.foreignRequired.includes(field)) return "required";
  return rules.fields[field];
}

/** What is known about the guest. Placeholder values from a booking count as not filled in. */
export type GuestDetails = {
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  nationality?: string | null;
  idType?: string | null;
  idNumber?: string | null;
  idExpiryDate?: string | null;
  hasIdPhoto?: boolean;
};

/** Values the booking form saves when it does not know a detail yet. */
const PLACEHOLDER_ID_PREFIX = "PENDING-";
const PLACEHOLDER_DATES = new Set(["9999-12-31", "1900-01-01"]);

const blank = (v: string | null | undefined) => !v || !v.trim();

/** True when an ID of this type has an expiry date to ask for. */
export const idTypeHasExpiry = (idType: string | null | undefined) => idType !== "national_id";

export function hasValue(field: CheckInField, g: GuestDetails): boolean {
  switch (field) {
    case "phone":
      return !blank(g.phone) && (g.phone ?? "").replace(/\D/g, "").length >= 5;
    case "email":
      return !blank(g.email) && (g.email ?? "").includes("@");
    case "address":
      return !blank(g.address);
    case "nationality":
      return (g.nationality ?? "").trim().length === 2;
    case "idNumber":
      return !blank(g.idType) && !blank(g.idNumber) && !(g.idNumber ?? "").trim().toUpperCase().startsWith(PLACEHOLDER_ID_PREFIX);
    case "idExpiry":
      return !blank(g.idExpiryDate) && !PLACEHOLDER_DATES.has((g.idExpiryDate ?? "").trim());
    case "idPhoto":
      return Boolean(g.hasIdPhoto);
  }
}

/** True when this field applies to this guest at all (an expiry only for IDs that expire). */
function applies(field: CheckInField, g: GuestDetails): boolean {
  if (field === "idExpiry") return idTypeHasExpiry(g.idType ?? null);
  return true;
}

/**
 * The required fields this guest has not filled in, in form order. Only fields the place can capture are checked:
 * an ID photo is never asked at the desk, and online check-in never asks for an ID number.
 */
export function missingRequired(
  rules: CheckInRules,
  guest: GuestDetails,
  opts: { hotelCountry: string | null | undefined; channel: CheckInChannel },
): CheckInField[] {
  const foreign = isForeignGuest(guest.nationality, opts.hotelCountry);
  return CHANNEL_FIELDS[opts.channel].filter(
    (f) => fieldModeFor(rules, f, foreign) === "required" && applies(f, guest) && !hasValue(f, guest),
  );
}

/** One clear sentence listing what is missing, or null when nothing is. */
export function missingMessage(missing: readonly CheckInField[]): string | null {
  if (missing.length === 0) return null;
  const names = missing.map((f) => {
    const l = CHECKIN_FIELD_LABELS[f];
    return l.startsWith("ID") ? l : l.charAt(0).toLowerCase() + l.slice(1);
  });
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `This hotel needs the guest's ${list} before check-in.`;
}
