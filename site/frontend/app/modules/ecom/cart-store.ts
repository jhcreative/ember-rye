// The client-held cart (ECOM-FRESH-M3a). Pure state logic, storage injected, so it unit-tests
// standalone (cart-store.test.ts) — the DOM half lives in cart-enhance.ts. Salvaged from the
// removed E7 module (ECOM-E6) and re-keyed for the `sellable` substrate and its variants.
//
// WHY CLIENT-HELD IS THE DESIGN, NOT A SHORTCUT (ADR-0057): the checkout POST carries page
// references and quantities ONLY — there is no field a price could arrive in, and the server
// binds every amount from its own `sellable_ext` read (AC-M3b.08). So the cart holds NOTHING
// authoritative: `price_cents`/`price_display`/`title` here are cached DISPLAY data, and a
// tampered localStorage entry can lie only to its own screen. No server table, no session, no
// server round-trip to browse — the compute-restraint default.
//
// STORAGE AND CONSENT (CONSENT-01): this is `localStorage`, and it is *strictly necessary* —
// storage for a basket the visitor explicitly filled is the textbook ePrivacy exemption, the
// same category as the auth cookie. It is NOT the recognition token, which is convenience and
// personalisation and therefore consent-gated at M3b. Keep the two apart: a cart that stopped
// working until a banner was accepted would be a consent surface holding a purchase hostage.

/** One option set as sold — "Size"/"Small" (ECOM-FRESH-M2g). Two pairs maximum, ever. */
export interface VariantPair {
  key: string;
  value: string;
}

export interface CartLine {
  /** The sellable's core page id — the ADR-0057 checkout reference. */
  page_id: string;
  /** /shop/<slug> — the line's link target. */
  slug: string;
  /** Cached display title. */
  title: string;
  /** Which facet this is. Drives the line's UNIT NOUN — seats are not units (AC-M3a.03). */
  sellable_kind: "service" | "physical_good" | "event";
  /** Cached integer cents — display-only (the subtotal's input). */
  price_cents: number;
  /** Cached server-formatted price string — rendered verbatim (price parity, ADR-0058 §4). */
  price_display: string;
  /** The selection as chosen, in the author's option-set order. Empty when the sellable has
   *  no variants — which is every sellable until M2g lands, and most of them after. */
  variant: VariantPair[];
  qty: number;
  /** The page's cover, cached at add time so the drawer can picture the line. Null when the
   *  sellable has no cover — the row then renders without one (John, 2026-08-03). */
  thumb?: string | null;
  /** Stock/seat cap when known; null = uncapped (a service). */
  max_qty: number | null;
  /** Set when a refresh finds the sellable gone: the line renders unavailable and removable,
   *  never silently dropped (PQ-5 — a disappearing line is a lie about what you chose). */
  unavailable?: boolean;
}

export { CART_KEY } from "./cart-key";
import { CART_KEY } from "./cart-key";

const QTY_MIN = 1;
const QTY_MAX = 99;

/** The storage face the store needs — `window.localStorage` satisfies it; tests inject a map. */
export interface CartStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * A line's IDENTITY — page id plus the variant selection.
 *
 * This is the whole reason M2g was scoped before this story (AC-M3a.09): Small and Large are
 * two lines that must never merge, and identity by `page_id` alone would silently add a Large
 * to a Small's quantity. The pairs are joined in the order the author declared them, so the key
 * is stable without sorting — sorting would make "Size/Small + Colour/Red" and
 * "Colour/Red + Size/Small" the same line, which is correct but hides an emitter bug rather
 * than exposing it.
 *
 * A variant-less sellable keys on the page id alone, so today's lines are exactly today's shape.
 */
export function lineKey(pageId: string, variant: VariantPair[] = []): string {
  if (variant.length === 0) return pageId;
  return `${pageId}|${variant.map((v) => `${v.key}=${v.value}`).join("|")}`;
}

function keyOf(line: CartLine): string {
  return lineKey(line.page_id, line.variant);
}

function clampQty(qty: number, maxQty: number | null): number {
  const cap =
    maxQty === null ? QTY_MAX : Math.min(QTY_MAX, Math.max(QTY_MIN, maxQty));
  return Math.min(cap, Math.max(QTY_MIN, Math.trunc(qty)));
}

function isVariantPair(v: unknown): v is VariantPair {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as VariantPair).key === "string" &&
    typeof (v as VariantPair).value === "string"
  );
}

/** Load the cart; a missing/corrupt/wrong-shape entry is an EMPTY cart, never a throw
 *  (a visitor with mangled storage still shops — honest degradation, not a broken page). */
export function loadCart(storage: CartStorage): CartLine[] {
  try {
    const raw = storage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (l): l is CartLine =>
          typeof l === "object" &&
          l !== null &&
          typeof (l as CartLine).page_id === "string" &&
          typeof (l as CartLine).qty === "number" &&
          typeof (l as CartLine).price_cents === "number",
      )
      .map((l) => ({
        ...l,
        // A cart written before variants existed has no `variant` key at all. Normalising on
        // read means every consumer can treat it as an array without a per-call-site guard.
        variant: Array.isArray(l.variant)
          ? l.variant.filter(isVariantPair)
          : [],
      }));
  } catch {
    return [];
  }
}

export function saveCart(storage: CartStorage, lines: CartLine[]): void {
  storage.setItem(CART_KEY, JSON.stringify(lines));
}

/** Add (or bump) a line — the same page id AND the same variant merges by quantity; a
 *  different variant of the same sellable is its own line. */
export function addLine(
  lines: CartLine[],
  line: Omit<CartLine, "qty">,
  qty = 1,
): CartLine[] {
  const key = lineKey(line.page_id, line.variant);
  const existing = lines.find((l) => keyOf(l) === key);
  if (existing) {
    return lines.map((l) =>
      keyOf(l) === key
        ? { ...l, ...line, qty: clampQty(l.qty + qty, line.max_qty) }
        : l,
    );
  }
  return [...lines, { ...line, qty: clampQty(qty, line.max_qty) }];
}

/** Set a line's quantity (clamped to 1..99 and to the stock/seat cap). */
export function setQty(
  lines: CartLine[],
  key: string,
  qty: number,
): CartLine[] {
  return lines.map((l) =>
    keyOf(l) === key ? { ...l, qty: clampQty(qty, l.max_qty) } : l,
  );
}

export function removeLine(lines: CartLine[], key: string): CartLine[] {
  return lines.filter((l) => keyOf(l) !== key);
}

export function cartCount(lines: CartLine[]): number {
  return lines.reduce((n, l) => n + (l.unavailable ? 0 : l.qty), 0);
}

/**
 * The subtotal in integer cents over AVAILABLE lines — the ONE client-computed number
 * (AC-M3a.05), and it is display only. M3b re-prices everything server-side regardless, so
 * nothing downstream may ever mistake this for a source of truth. Integer arithmetic only.
 */
export function subtotalCents(lines: CartLine[]): number {
  return lines.reduce(
    (sum, l) => sum + (l.unavailable ? 0 : l.price_cents * l.qty),
    0,
  );
}

/**
 * The quantity box's accessible name, ONE form wherever a quantity is chosen: the product
 * page's box and the cart's stepper both read "Quantity of seats" (bookings, items). The
 * number itself is the input's value, which a screen reader speaks with the name, so the name
 * carries only the unit and can never go stale when the buyer changes the count in place.
 * No dash (PQ-34).
 */
export function quantityAriaLabel(kind: CartLine["sellable_kind"]): string {
  const unit = kind === "event" ? "seats" : kind === "service" ? "bookings" : "items";
  return `Quantity of ${unit}`;
}

/**
 * What a line's quantity MEANS, in the buyer's words (AC-M3a.03).
 *
 * An event line carries seats and a physical line carries units, and the cart says which —
 * "2 seats" is a fact about the thing bought, while a generic "Qty 2" makes the buyer work out
 * whether they booked two seats or two events. A service never reaches the cart (Buy Now only),
 * but it has an honest noun here anyway rather than a fallthrough that would read oddly if it
 * ever did.
 */
export function quantityLabel(line: CartLine): string {
  if (line.sellable_kind === "event") {
    return line.qty === 1 ? "1 seat" : `${line.qty} seats`;
  }
  if (line.sellable_kind === "service") {
    return line.qty === 1 ? "1 booking" : `${line.qty} bookings`;
  }
  return line.qty === 1 ? "1 item" : `${line.qty} items`;
}
