// The selector's decisions, extracted from its markup (ECOM-FRESH-M2g).
//
// Two questions, both pure and both unit-tested here because `frontend-react` has no jsdom:
// which option VALUES are still buyable, and which combination a selection names. The
// server owns both answers for the sale itself; this is the same arithmetic run early so a
// buyer is never offered something that will be refused at the till.

import type { OfferRead, OptionSetRead } from "./ecom-api";

/** The wire-shaped subset of an OFFER the page embeds for its enhancer (ECOM-VAR-01: the
 *  choices are the purchasable selections — counted rows × the price-only value — never the
 *  rows alone, so a price-only adjustment and a value's picture ride with the price). */
export interface VariantChoice {
  values: string[];
  price_cents: number;
  price_display: string;
  available: boolean;
  /** The server's own cue for this combination ("Out of stock"), or null when quiet. */
  display: string | null;
  /** The RESOLVED cover for this selection (a value's picture), or null = the sellable's. */
  image: string | null;
}

export function toChoices(offers: OfferRead[]): VariantChoice[] {
  return offers.map((o) => ({
    values: o.options.map((p) => p.value),
    price_cents: o.price_cents,
    price_display: o.price_display,
    available: o.availability.schema_org === "InStock",
    display: o.availability.display,
    image: o.image_media_id,
  }));
}

/**
 * Is this VALUE still buyable in some combination?
 *
 * With one option set the answer is the combination's own. With two it is subtler and
 * this is the honest form: Small is gone only when EVERY colour of Small is gone. Marking
 * Small unavailable because Small/Red sold out would hide a shirt that is on the shelf.
 */
export function valueIsAvailable(
  choices: VariantChoice[],
  setIndex: number,
  value: string,
): boolean {
  const containing = choices.filter((c) => c.values[setIndex] === value);
  return containing.some((c) => c.available);
}

/**
 * The combination a selection names, or null while it is incomplete.
 *
 * Order matters and is the author's: `option_sets[0]` is the first select. A partial
 * selection returns null rather than a guess — picking "the first size" for someone who
 * chose only a colour is how a buyer receives the wrong thing.
 */
export function matchChoice(
  choices: VariantChoice[],
  selection: (string | null)[],
): VariantChoice | null {
  if (selection.some((v) => !v)) return null;
  return (
    choices.find(
      (c) =>
        c.values.length === selection.length &&
        c.values.every((v, i) => v === selection[i]),
    ) ?? null
  );
}

/**
 * What the buy control should do right now, given a selection.
 *
 * One function so the page, the button and the price cue cannot disagree: an enabled
 * button and a sold-out cue on the same screen is the contradiction this prevents.
 */
export function buyState(
  choices: VariantChoice[],
  selection: (string | null)[],
): {
  enabled: boolean;
  priceDisplay: string | null;
  note: string | null;
  priceCents: number | null;
  /** The cover the fold and the cart line should show for this selection — a value's
   *  picture when the chosen selection has one, else null for "the sellable's own". Null
   *  too while the selection is incomplete: the picture never guesses ahead of the buyer. */
  image: string | null;
} {
  if (choices.length === 0)
    return { enabled: true, priceDisplay: null, note: null, priceCents: null, image: null };
  const chosen = matchChoice(choices, selection);
  if (chosen === null) {
    // Nothing is wrong yet — the buyer simply has not finished choosing, so the control
    // waits rather than accusing them of an error (FORMS-02: disable, do not scold).
    return { enabled: false, priceDisplay: null, note: null, priceCents: null, image: null };
  }
  return {
    enabled: chosen.available,
    priceDisplay: chosen.price_display,
    priceCents: chosen.price_cents,
    note: chosen.available
      ? chosen.display
      : (chosen.display ?? "Out of stock"),
    image: chosen.image,
  };
}

/** The empty selection for a set of option sets — one slot per select, in author order. */
export function emptySelection(sets: OptionSetRead[]): (string | null)[] {
  return sets.map(() => null);
}
