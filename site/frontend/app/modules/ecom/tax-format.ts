// Tax rates: the decimal a merchant types ⇄ the integer the wire and the column carry.
//
// WHY THIS IS ITS OWN FILE. It is the whole reason a rate can be wrong by a factor of ten,
// and `frontend-react` has NO component-test tooling — vitest here is node-only and `.test.ts`
// only, so anything left inside a component is testable only through Docker. Pure functions in
// their own module are the difference between "covered" and "we looked at it once".
//
// WHY NOT THE `NumberInput` PRIMITIVE. It parses with `parseInt`, so "5.75" becomes 5 as the
// merchant types it — a rate silently an order of magnitude wrong, in the one place where being
// wrong means undercollecting tax on every order. A text field plus this parser is honest about
// what it accepts and refuses the rest visibly.

/** Thousandths of a percent: 5750 = 5.750%. Matches `*_rate_millipercent` end to end. */
export const MILLIPERCENT_SCALE = 1000;

/** 100.000% — the same ceiling the API and the DB CHECK enforce. */
export const MAX_MILLIPERCENT = 100_000;

/** The stored integer, as the merchant should see it: 5750 → "5.75", 8000 → "8". */
export function millipercentToInput(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  // toFixed(3) then strip the trailing zeros, so 5.750 reads "5.75" and 8.000 reads "8" —
  // a rate table full of "5.750" is noise, and a merchant checking their own numbers against a
  // state's website wants to see what they typed.
  return (value / MILLIPERCENT_SCALE).toFixed(3).replace(/\.?0+$/, "");
}

export type RateParse =
  | { ok: true; millipercent: number }
  | { ok: false; error: string };

/**
 * Parse what a merchant typed into the stored integer.
 *
 * Deliberately strict. Every rejection below is a value that would otherwise be STORED as
 * something other than what the person meant:
 *
 *   ""        — an empty rate is not zero. Zero is a declaration ("I file here and charge
 *               nothing"); empty is an unfinished row, and saving it would invent the claim.
 *   "5.75%"   — the percent sign is the merchant's unit, not part of the number. Accepting it
 *               by stripping is friendlier than refusing, so we strip it.
 *   "5,75"    — a decimal comma parses as 5 under `Number()`. Refused rather than silently
 *               becoming a rate ten times too small.
 *   "5.7551"  — more precision than the column holds. Rounding it silently would store a
 *               number the merchant never agreed to; they are told instead.
 */
export function parseRate(raw: string): RateParse {
  const trimmed = raw.trim().replace(/%$/, "").trim();
  if (trimmed === "") return { ok: false, error: "Enter a rate, or 0 if nothing is charged." };
  if (trimmed.includes(",")) {
    return { ok: false, error: "Use a decimal point, not a comma — 5.75" };
  }
  // Anchored: `Number()` happily accepts "0x10", "1e3" and " 5 ", none of which anyone typed
  // on purpose in a tax field.
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: "Rates are digits and an optional decimal point — 5.75" };
  }

  const decimals = trimmed.split(".")[1]?.length ?? 0;
  if (decimals > 3) {
    return { ok: false, error: "Three decimal places at most — 5.750" };
  }

  // Scale BEFORE rounding, and round rather than truncate: 5.75 * 1000 is 5749.999999999999 in
  // IEEE 754, and `Math.trunc` would store 5749 — a rate that is wrong in the last place on
  // every single order, and invisible until someone reconciles a quarter.
  const millipercent = Math.round(Number(trimmed) * MILLIPERCENT_SCALE);
  if (millipercent > MAX_MILLIPERCENT) {
    return { ok: false, error: "That is over 100%." };
  }
  return { ok: true, millipercent };
}
