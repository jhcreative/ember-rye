// Cents-safe money conversion for the Commerce editor tab (AC-M2d.03 / ADR-0058 §4) and,
// since M3a, for the two DISPLAY-only amounts that have no server-rendered companion string.
//
// SALVAGED from the removed E7 module. `centsToDisplay` was deliberately left behind at M2d —
// "it existed for E7's cart subtotal, and there is no cart until M3." M3a is that cart, and it
// arrives with a second caller (the offer rail's shipping note), which is what earns it a place
// here rather than a copy in each file (PQ-4).
//
// Money is INTEGER CENTS end to end. The author types a decimal ("19.99"); the wire
// carries `price_cents: 1999`. The conversion is done with STRING SPLITTING + integer
// arithmetic, never `parseFloat(x) * 100` — a float round-trip is exactly how $19.99
// becomes 1998 or 2000, and that defect would then be inherited by the visible rail
// (the offer rail) and the JSON-LD Offer, which both read the same stored integer.
//
// Pure + core-free on purpose: it unit-tests standalone (money.test.ts) and mirrors the
// backend's `commerce.format_price` split (`divmod(price_cents, 100)`), so the client's
// display and the server's `price_display` cannot disagree.

// Optional whole part, optional fractional part of 0–2 digits. Anything else — a third
// decimal, a letter, a minus sign — fails to match and is REJECTED rather than silently
// rounded (PQ-5: we never quietly change the number the author typed).
const MONEY_SHAPE = /^(\d*)(?:\.(\d{0,2}))?$/;

/**
 * A typed money string → integer cents, or `null` when the input is not a valid
 * non-negative amount. Currency symbols, thin spaces and thousands separators are
 * tolerated ("$1,299.00" → 129900); a third decimal place is not ("19.999" → null).
 */
export function inputToCents(input: string): number | null {
  const cleaned = input.trim().replace(/[$£€\s,]/g, "");
  if (cleaned === "") return null;

  const match = MONEY_SHAPE.exec(cleaned);
  if (!match) return null;

  const [, whole, frac] = match;
  // "." alone matches the shape with both groups empty — not an amount.
  if (whole === "" && (frac === undefined || frac === "")) return null;

  const dollars = whole === "" ? 0 : Number.parseInt(whole, 10);
  // "19.9" means 90 cents, not 9 — pad on the RIGHT to the minor unit's two digits.
  const minor =
    frac === undefined || frac === ""
      ? 0
      : Number.parseInt(frac.padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(dollars)) return null;

  return dollars * 100 + minor;
}

/**
 * Integer cents → the editable display value ("19.99"). Integer division + a padded
 * remainder — the same split `commerce.format_price` performs server-side, so the
 * round trip `1999 → "19.99" → 1999` is exact. A non-integer or negative input has no
 * honest rendering, so it yields "" (the empty field) rather than a made-up number.
 */
export function centsToInput(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) return "";
  const whole = Math.trunc(cents / 100);
  const minor = cents % 100;
  return `${whole}.${String(minor).padStart(2, "0")}`;
}

/**
 * Integer cents → a display amount ("$28.00").
 *
 * For the amounts that have NO server-formatted companion: the cart subtotal (M3a) and the
 * rail's shipping note (M2c). It mirrors the backend's `commerce.format_price` exactly —
 * integer minor units, a two-digit pad, `$` only for USD so a non-USD amount is labelled
 * rather than mislabelled.
 *
 * It is deliberately NOT a general price formatter. A sellable's own price is
 * `price_display`, the string the server formatted, and it is rendered verbatim — that is
 * what price parity means (ADR-0058 §4), and re-formatting `price_cents` here would be the
 * exact drift the parity rule exists to prevent. When an amount gains a server-rendered
 * companion, it moves there and stops being this function's business.
 */
export function centsToDisplay(cents: number, currency: string): string {
  const major = Math.floor(cents / 100);
  const minor = String(Math.abs(cents % 100)).padStart(2, "0");
  const amount = `${major}.${minor}`;
  return currency === "USD" ? `$${amount}` : `${amount} ${currency}`;
}
