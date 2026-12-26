/*
 * Turning what someone types into the guest search into database filters. Every filter must match.
 *
 * A phone number is saved however it was typed (+2348034569772, 0803 456 9772), so a number is matched on its
 * digits, without the leading 0 or 234 that says the same thing two ways.
 */

const clean = (word: string) => word.replace(/[%_()]/g, "\\$&");

/** The digits that matter in a phone number, or null when the text isn't one. */
export function phoneCore(text: string): string | null {
  if (!/^\+?[\d\s().-]+$/.test(text.trim())) return null;
  const digits = text.replace(/\D/g, "");
  if (digits.length < 4) return null;
  const core = digits.replace(/^(?:(?:00)?234|0)0?/, "");
  return core.length >= 3 ? core : null;
}

/** Matches the digits in order whatever sits between them: spaces, dashes or brackets. */
const anyGaps = (digits: string) => `%${digits.split("").join("%")}%`;

function filterFor(text: string): string {
  const word = clean(text);
  const parts = ["first_name", "last_name", "phone", "email", "id_number"].map((c) => `${c}.ilike.%${word}%`);
  const core = phoneCore(text);
  // Short pieces of a number must sit together, or they would match almost anyone.
  if (core) parts.push(`phone.ilike.${core.length >= 7 ? anyGaps(core) : `%${core}%`}`);
  if (core && core.length >= 7) parts.push(`id_number.ilike.${anyGaps(text.replace(/\D/g, ""))}`);
  return parts.join(",");
}

export function guestSearchFilters(search: string): string[] {
  const text = search.trim();
  // "0803 456 9772" is one number, not three words.
  const digits = text.replace(/\D/g, "");
  if (digits.length >= 7 && phoneCore(text)) return [filterFor(digits)];
  return text.split(/[\s,]+/).filter(Boolean).map(filterFor);
}
