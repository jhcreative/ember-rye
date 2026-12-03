// The Commerce tab's form shape and its form→wire serialization (ECOM-FRESH-M2d).
//
// WHY THIS FILE EXISTS, SEPARATELY FROM CommerceTab.tsx: `frontend-react` has no jsdom and no
// component-test tooling, and its standalone vitest config runs in a plain `node` environment
// WITHOUT the React plugin. So a test that reaches into a `.tsx` drags `react` into a resolver
// that cannot load it, and the whole suite file fails to collect — which is exactly what
// `commerce-form.test.ts` did in CI ("Cannot find module './cjs/react.development.js'") while
// reading as an ordinary unit test.
//
// The repo's rule, restated where it bit: UI logic that is not extracted to a pure module is
// testable ONLY through Docker. `toWrite` is the client half of the facet-conditional contract
// (AC-M2d.01/.02/.03) and deserves better than that, so it lives here — pure, React-free, and
// importable by both the tab and its test.

import type {
  EventWrite,
  PhysicalGoodWrite,
  SellableWrite,
  ServiceWrite,
} from "./ecom-api";
import { zonedInputToInstant } from "./event-time";
import { inputToCents } from "./money";

export type SellableKind = "physical_good" | "service" | "event";
export type Bookable = "offered" | "paused";

// The form's own shape: form-friendly types (strings the controls bind to, "" for unset)
// that serialize to the contract at the save boundary. A `type`, not an interface, so it
// satisfies useForm's `Record<string, unknown>` constraint.
export type CommerceForm = {
  sellable_kind: SellableKind;
  brand: string;
  /** The add-on's page id, "" for none (John, 2026-09-17). */
  addon_page_id: string;
  /** The DISPLAY value the author edits ("19.99"). `price_cents` is derived at save. */
  price: string;
  currency: string;
  // Physical-good fields — bound only while sellable_kind === "physical_good".
  inventory_units: number | null;
  /** "" = ships FREE (the default); a money string ("5.00") = flat per-unit cost. */
  sku: string;
  gtin: string;
  // Service field — bound only while sellable_kind === "service".
  bookable: Bookable | "";
  // Event fields — bound only while sellable_kind === "event". The datetimes are
  // `datetime-local` values ("2026-08-15T19:00"), i.e. WALL-CLOCK time in the site's
  // zone. They are converted to an offset-bearing instant at the save boundary.
  capacity: number | null;
  starts_at: string;
  ends_at: string;
  /** ECOM-GAL-01 — the page gallery binding chosen for the fold, by name. "" = none, which
   *  is a real answer (the page falls back to its cover, then to a typographic name-cover)
   *  and serializes as an explicit `null` rather than being pruned like an unset sku. */
  gallery_name: string;
  /** The two-letter state the event is HELD in, for tax. "" = not set, which a shop that
   *  charges tax refuses to sell — it is the one fact that decides a ticket's jurisdiction,
   *  and it is per EVENT because a shop can run Florida in winter and Michigan in summer. */
  event_state: string;
};

/**
 * The form values → the wire contract, facet-conditionally.
 *
 * Only the selected facet's fields are emitted, so the payload can never carry a field the
 * union forbids. Empty optionals are PRUNED (omitted, not sent as ""), so an unfilled sku
 * stores as an honest absence. And a record that is not yet COMPLETE — no valid price, no
 * facet-required signal — returns `null`: incomplete work stays in the editor and is never
 * PUT, so an autosave can never 422 on half-made work.
 *
 * `siteZone` is INJECTED rather than read from module state, the same posture the backend's
 * `derive_availability` takes with `now`: a serializer that reads an ambient clock is a
 * function whose result cannot be reproduced from its arguments. It defaults to null — the
 * browser's clock — because that is what an unconfigured site already means everywhere else
 * in this module, and the field hint says so out loud rather than claiming a site clock it
 * cannot honour.
 */
export function toWrite(
  values: CommerceForm,
  siteZone: string | null = null,
): SellableWrite | null {
  const priceCents = inputToCents(values.price);
  if (priceCents === null || values.currency.length !== 3) return null;

  const base = {
    brand: values.brand.trim() || null,
    price_cents: priceCents,
    currency: values.currency,
    // Explicit null, never omitted: "no product gallery" is a decision the author can make
    // and un-make, so the save must be able to CLEAR a previous choice. An omitted field
    // would leave the old name standing and make "None" a selection that does nothing.
    gallery_name: values.gallery_name.trim() || null,
    addon_page_id: values.addon_page_id || null,
  };

  if (values.sellable_kind === "service") {
    if (values.bookable === "") return null;
    const service: ServiceWrite = {
      ...base,
      sellable_kind: "service",
      bookable: values.bookable,
    };
    return service;
  }

  if (values.sellable_kind === "event") {
    const startsAt = zonedInputToInstant(values.starts_at, siteZone);
    if (startsAt === null) return null;
    if (values.capacity === null || values.capacity < 0) return null;
    const event: EventWrite = {
      ...base,
      sellable_kind: "event",
      capacity: values.capacity,
      starts_at: startsAt,
    };
    // OMITTED when unset, never sent as "" — an unset state must store as an honest absence
    // (the contract refuses a two-character pattern anyway, so "" would be a 422).
    if (values.event_state.trim() !== "") {
      event.event_state = values.event_state.trim().toUpperCase();
    }
    const endsAt = zonedInputToInstant(values.ends_at, siteZone);
    if (values.ends_at.trim() !== "") {
      // A typed-but-unparseable end is INCOMPLETE, never silently dropped — dropping it
      // would store "no end" for an author who stated one.
      if (endsAt === null || endsAt <= startsAt) return null;
      event.ends_at = endsAt;
    }
    return event;
  }

  if (values.inventory_units === null || values.inventory_units < 0)
    return null;
  const good: PhysicalGoodWrite = {
    ...base,
    sellable_kind: "physical_good",
    inventory_units: values.inventory_units,
  };
  // Shipping is NOT a sellable field since ecom08 — it is per order, from the shop's tier
  // table on the Commerce tab (ADR-0091 §2). Nothing here sends one.
  const sku = values.sku.trim();
  const gtin = values.gtin.trim();
  if (sku) good.sku = sku;
  if (gtin) good.gtin = gtin;
  return good;
}
