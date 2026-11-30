/* Browser-safe: how old a guest is, and whether they are a minor who needs a parent or guardian. */

/** Below this age a guest can't check in on their own: a parent or guardian's details are taken. */
export const ADULT_AGE = 18;

/** Placeholder birth date the system stores when a booking was made without one. */
export const UNKNOWN_BIRTH_DATE = "1900-01-01";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real birth date as YYYY-MM-DD, or null when it is missing or the placeholder. */
export function knownBirthDate(dob: string | null | undefined): string | null {
  const d = (dob ?? "").slice(0, 10);
  if (!DAY.test(d) || d === UNKNOWN_BIRTH_DATE) return null;
  return d;
}

/** Whole years old on a given day (both YYYY-MM-DD). Null if either date is missing. */
export function ageOn(dob: string | null | undefined, day: string | null | undefined): number | null {
  const birth = knownBirthDate(dob);
  const on = (day ?? "").slice(0, 10);
  if (!birth || !DAY.test(on)) return null;
  const [by, bm, bd] = birth.split("-").map(Number) as [number, number, number];
  const [y, m, d] = on.split("-").map(Number) as [number, number, number];
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

/** True when the guest is under 18 on the day they check in. Unknown birth dates are not treated as minors. */
export function isMinorOn(dob: string | null | undefined, day: string | null | undefined): boolean {
  const age = ageOn(dob, day);
  return age !== null && age < ADULT_AGE;
}

export const GUARDIAN_RELATIONSHIPS = ["parent", "guardian"] as const;
export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number];
export const GUARDIAN_RELATIONSHIP_LABELS: Record<GuardianRelationship, string> = {
  parent: "Parent",
  guardian: "Legal guardian",
};
