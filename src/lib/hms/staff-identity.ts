/*
 * Staff sign in with a username, not an email. Supabase still needs an email behind every login, so each
 * staff login gets a hidden one that can never receive mail (the .invalid domain is reserved for that).
 * A person types "amaka@grand-hotel.com" (username@hotel.com) and the sign-in turns that into the hidden email.
 * That can also be a real email, so the sign-in tries the real email first and the staff login second.
 * The older "amaka@grand-hotel" (no dot after the @) still works and is only ever a staff login.
 * Pure and dependency-free: used by the login page, the staff routes and tests.
 */

export const STAFF_EMAIL_SUFFIX = "staff.xyvoo.invalid";

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

/** Lower-cases and checks a username; null when it isn't allowed (3-32 letters, digits, dot, dash, underscore). */
export function normalizeUsername(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  return USERNAME_RE.test(value) ? value : null;
}

/** The part of a hotel's address used in the hidden email and in what staff type at sign-in. */
export function normalizeHotelKey(slug: string): string {
  return slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function staffInternalEmail(username: string, hotelSlug: string): string {
  return `${username}@${normalizeHotelKey(hotelSlug)}.${STAFF_EMAIL_SUFFIX}`;
}

/** The domain staff type after the @: "firefly.com" for the hotel "firefly". */
export const STAFF_SIGN_IN_TLD = "com";

/** What a staff login is shown and typed as: username@hotel.com. */
export function staffSignInName(username: string, hotelSlug: string): string {
  return `${username}@${normalizeHotelKey(hotelSlug)}.${STAFF_SIGN_IN_TLD}`;
}

/**
 * The username and hotel inside "amaka@grand-hotel.com" or the older "amaka@grand-hotel"; null for anything else.
 * "x@hotel.com" can also be a real email, so the sign-in tries that first (see signInEmailsFor).
 */
export function parseStaffIdentifier(identifier: string): { username: string; hotel: string } | null {
  const value = identifier.trim();
  const at = value.lastIndexOf("@");
  if (at <= 0) return null;
  let domain = value.slice(at + 1).toLowerCase();
  const suffix = `.${STAFF_SIGN_IN_TLD}`;
  if (domain.endsWith(suffix)) domain = domain.slice(0, -suffix.length);
  if (!domain || domain.includes(".")) return null;
  const username = normalizeUsername(value.slice(0, at));
  const hotel = normalizeHotelKey(domain);
  return username && hotel ? { username, hotel } : null;
}

/**
 * The emails the sign-in form tries, in order. "amaka@grand-hotel" is only ever a staff login;
 * "amaka@grand-hotel.com" is tried as a real email first, then as the staff login.
 */
export function signInEmailsFor(identifier: string): string[] {
  const value = identifier.trim();
  const staff = parseStaffIdentifier(value);
  if (!staff) return [value];
  const internal = staffInternalEmail(staff.username, staff.hotel);
  const domain = value.slice(value.lastIndexOf("@") + 1);
  return domain.includes(".") ? [value, internal] : [internal];
}

/** The first email the sign-in form sends to Supabase. */
export function signInEmailFor(identifier: string): string {
  return signInEmailsFor(identifier)[0];
}

/** The username@hotel.com a person types, from the hidden email; null for a normal email. */
export function staffIdentifierFromEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const match = email.toLowerCase().match(/^([^@]+)@([a-z0-9-]+)\.staff\.xyvoo\.invalid$/);
  return match ? `${match[1]}@${match[2]}.${STAFF_SIGN_IN_TLD}` : null;
}

export function isInternalStaffEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.toLowerCase().endsWith(`.${STAFF_EMAIL_SUFFIX}`));
}
