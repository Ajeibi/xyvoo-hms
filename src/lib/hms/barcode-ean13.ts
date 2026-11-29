/*
 * EAN-13 barcodes: check digits, in-store codes and the bars for a printed label. Pure, so the label page and
 * the tests use the same code. A 12-digit UPC-A is printed as the EAN-13 with a leading 0 (scanners read both).
 * In-store codes start with 2 (the GS1 range for restricted, in-store use), so they never clash with a
 * manufacturer's code.
 */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((p) => [...p].map((b) => (b === "0" ? "1" : "0")).join(""));
const G = R.map((p) => [...p].reverse().join(""));
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** The check digit for the first 12 digits of an EAN-13 (or the first 7 of an EAN-8, same rule). */
export function eanCheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return (10 - (sum % 10)) % 10;
}

/** The EAN-13 a code prints as, or null: 13 digits with a valid check digit, or a valid 12-digit UPC-A. */
export function asEan13(code: string | null | undefined): string | null {
  const c = (code ?? "").trim();
  const full = /^\d{12}$/.test(c) && eanCheckDigit(c.slice(0, 11)) === Number(c[11]) ? `0${c}` : c;
  if (!/^\d{13}$/.test(full)) return null;
  return eanCheckDigit(full.slice(0, 12)) === Number(full[12]) ? full : null;
}

/** A new in-store EAN-13: 2, then 11 digits from `random` (0..1), then the check digit. */
export function inStoreEan13(random: () => number = Math.random): string {
  let body = "2";
  for (let i = 0; i < 11; i++) body += String(Math.floor(random() * 10) % 10);
  return body + eanCheckDigit(body);
}

/** The 95 modules (1 = bar) of a valid EAN-13. */
export function ean13Modules(ean: string): string {
  const code = asEan13(ean);
  if (!code) throw new Error("Not a valid EAN-13");
  const parity = PARITY[Number(code[0])];
  let out = "101";
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === "L" ? L : G)[Number(code[i])];
  out += "01010";
  for (let i = 7; i <= 12; i++) out += R[Number(code[i])];
  return out + "101";
}

/** Bars as [x, width] runs in module units, for drawing an SVG. */
export function ean13Bars(ean: string): { x: number; w: number; guard: boolean }[] {
  const modules = ean13Modules(ean);
  const guardAt = (i: number) => i < 3 || (i >= 45 && i < 50) || i >= 92;
  const bars: { x: number; w: number; guard: boolean }[] = [];
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== "1") continue;
    const last = bars[bars.length - 1];
    if (last && last.x + last.w === i && last.guard === guardAt(i)) last.w++;
    else bars.push({ x: i, w: 1, guard: guardAt(i) });
  }
  return bars;
}
