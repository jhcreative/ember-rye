// The Ecom module owns its OWN TypeScript types + fetch helpers — its endpoints are NOT
// in the core OpenAPI/types.gen.ts (module routers are injected at scaffold time, never
// into the core spec), exactly the Providers providers-api.ts posture. These types mirror
// modules/ecom/backend/schemas.py:SellableRead (the discriminated union on sellable_kind).
// Core-free, so the node builder and the body builder that import them unit-test standalone.

import type { ModuleApiFetch } from "../types";
import type { SectionBlock } from "../../lib/section/section-model";
import { workbenchFetch } from "../../lib/session-expired";

/**
 * The pillar slug the storefront claims — a sellable is a child of THIS top-level page.
 * Must match module.json `mount.page_key` and the migration's seeded pillar ('shop').
 * Defined ONCE here and imported by every claim site (pageBody, pageJsonLd, and M2d's
 * editorTab), so a pillar rename cannot desync one seam from the others.
 */
export const ECOM_PILLAR_SLUG = "shop";

export interface AvailabilityRead {
  /** What the page shows: null when quiet; else "N left" / "Out of stock" / "Unavailable". */
  display: string | null;
  /** schema.org ItemAvailability token: "InStock" | "OutOfStock". */
  schema_org: string;
}

export interface OptionPairRead {
  key: string;
  value: string;
}

/** What one option VALUE carries beyond its name (ECOM-VAR-01): a picture, and on the
 *  price-only set an adjustment. `price_delta_cents` is 0 on every counted value. */
export interface OptionValueRead {
  value: string;
  image_media_id: string | null;
  price_delta_cents: number;
}

/** One option set and its values, in the author's order (ECOM-FRESH-M2g). `counts` is false
 *  for the price-only set (ECOM-VAR-01); `details` runs parallel to `values`. */
export interface OptionSetRead {
  key: string;
  values: string[];
  counts: boolean;
  details: OptionValueRead[];
}

/** One PURCHASABLE SELECTION (ECOM-VAR-01): a counted combination crossed with a price-only
 *  value, with the price the till charges (server-formatted, ADR-0058 §4) and the resolved
 *  cover — the first set in author order whose chosen value has a picture, else null for
 *  "the sellable's own cover". The storefront's choices come from HERE, not from `variants`. */
export interface OfferRead {
  options: OptionPairRead[];
  price_cents: number;
  price_display: string;
  availability: AvailabilityRead;
  image_media_id: string | null;
}

/** One buyable combination, with its OWN resolved price and availability. */
export interface VariantRead {
  options: OptionPairRead[];
  price_cents: number;
  price_display: string;
  availability: AvailabilityRead;
  /** BACKLOG-0177 — the AUTHORED halves for the workbench editor: the row's own price or
   *  null when it inherits the sellable's; its count, null on a service. */
  price_override_cents: number | null;
  count_available: number | null;
}

interface SellableReadBase {
  page_id: string;
  brand: string | null;
  price_cents: number;
  currency: string;
  /** The ONE server-formatted price string ("$19.99"). Both the visible price and the
   *  JSON-LD Offer.price read THIS field — that is what price parity means in practice
   *  (ADR-0058 §4). Never re-format `price_cents` on this side. */
  price_display: string;
  availability: AvailabilityRead;
  /** Empty for a sellable with no variants — which is most of them, and why an empty
   *  list must render nothing at all (AC-M2g.03). */
  option_sets: OptionSetRead[];
  variants: VariantRead[];
  /** ECOM-VAR-01 — every purchasable selection; empty when there is nothing to choose. */
  offers: OfferRead[];
  /** ECOM-VAR-01 — the option set that adjusts the price without a count, or null. */
  price_only_key: string | null;
  /** ECOM-GAL-01 — the page gallery binding the author CHOSE for the fold, by name, or
   *  null for none. On the base because every facet can have pictures. Passed to core's
   *  `ctx.renderGallery(name)`; the module never sees the binding's contents. */
  gallery_name: string | null;
  /** v0.9.83 item 2 — the PITCH: the authored fold copy beside the cover, as core Section
   *  content nodes (the same shape a Section body holds), or null when none is written.
   *  Authored on the Sellable tab through `putFold`; never part of `SellableWrite`. */
  pitch: PitchNode[] | null;
  /** ECOM-PDP-01 — the rating of the reviews feed this sellable's page places, the SAME
   *  derivation the /shop card reads (`reviews_rating_by_page`, BACKLOG-0153), so the page and
   *  the card cannot show different stars. Both null when the page places no rated reviews —
   *  the template then shows nothing, never zero stars. */
  rating_average: number | null;
  rating_count: number | null;
  /** The ONE add-on offered beside this sellable (John, 2026-09-17), resolved — or null when
   *  none is named or the named page is not published. The buy row renders it as a checkbox;
   *  Add/Buy put it in the cart as its OWN line. */
  addon: AddonRead | null;
  /** The stored pointer, resolved or not — what the Commerce tab round-trips. */
  addon_page_id: string | null;
}

export interface AddonRead {
  page_id: string;
  slug: string;
  title: string;
  sellable_kind: "physical_good";
  price_cents: number;
  price_display: string;
  availability: AvailabilityRead;
  /** The add-on's resolved cover, for its cart line; UUID-shaped or null. */
  image_media_id: string | null;
}

export interface ServiceRead extends SellableReadBase {
  sellable_kind: "service";
  bookable: "offered" | "paused";
}

export interface PhysicalGoodRead extends SellableReadBase {
  sellable_kind: "physical_good";
  inventory_units: number;
  sku: string | null;
  gtin: string | null;
}

/** One occurrence, at one calendar moment, that many people attend (M2e). The two
 *  datetimes are ISO-8601 strings WITH an offset — the backend refuses a naive one. */
export interface EventRead extends SellableReadBase {
  sellable_kind: "event";
  capacity: number;
  starts_at: string;
  ends_at: string | null;
  /** The two-letter state this event is HELD in — what decides its tax. NULL until an
   *  author sets it; a shop that charges tax refuses to sell a ticket without one. */
  event_state: string | null;
}

/** The discriminated union, mirroring the backend's. */
export type SellableRead = ServiceRead | PhysicalGoodRead | EventRead;

/**
 * Read one sellable's commerce extension through CORE's preview-aware fetch.
 *
 * `apiFetch` and not a bare `fetch(apiUrl + path)`: a bare fetch is always anonymous, so it
 * cannot see a draft, and the editor preview would silently lose the module's whole render
 * (PQ-23). Routing through core means the module's read is exactly as permissive as the page
 * render it belongs to — never more, never less.
 *
 * A non-OK response is `null`, not a throw: the common cases are entirely ordinary — a child
 * of /shop that has no `sellable_ext` row yet (a fresh page before the Commerce tab is filled)
 * and a draft read anonymously. Both mean "not a sellable to render", and the caller returns
 * null so core renders the page normally.
 */
export async function fetchSellable(
  apiFetch: ModuleApiFetch,
  pageId: string,
): Promise<SellableRead | null> {
  try {
    const res = await apiFetch(`/api/modules/ecom/sellables/${pageId}`);
    if (!res.ok) return null;
    return (await res.json()) as SellableRead;
  } catch {
    // A transient backend failure must not take the whole page down with it — core
    // renders the page without the commerce body rather than 500ing on a product page.
    return null;
  }
}

// ── Editor-side helpers (M2d) ────────────────────────────────────────────────────────
// These run in the BROWSER, inside the authenticated workbench, so they use plain `fetch`
// with the session cookie rather than the server-side `apiFetch` the render seams use.

const BASE = "/api/modules/ecom";

// Draft keys the module's forms keep their in-progress value under across a login bounce
// (BACKLOG-0193, `keepDraft` / `takeDraft`). ONE place, so the save path that keeps a draft
// and the mount that takes it back cannot spell the key differently.
export const DRAFT_KEYS = {
  variants: (pageId: string) => `ecom:variants:${pageId}`,
  fold: (pageId: string) => `ecom:fold:${pageId}`,
  sellable: (pageId: string) => `ecom:sellable:${pageId}`,
  paidLine: () => "ecom:paid-line",
  config: (path: string) => `ecom:config:${path}`,
} as const;

/** The 401 answer every write returns. Never shown: the seam has already sent the page to
 *  /login by the time a toast could render — the string is what the caller's honest
 *  `ok: false` carries if something ever stops the redirect. */
const SESSION_EXPIRED: WriteResult = {
  ok: false,
  fieldErrors: {},
  message: "Signed out — your session expired.",
};

/** The write contract, mirroring the backend's `SellableExtIn` union. Optional fields are
 *  OMITTED rather than sent as null/"" — an unset sku must store as an honest absence. */
interface SellableWriteBase {
  brand: string | null;
  price_cents: number;
  currency: string;
  /** ECOM-GAL-01 — the chosen gallery binding's name, or null for "no product gallery".
   *  Sent on EVERY save (never omitted): unlike sku or shipping, null here is the author's
   *  answer rather than an unfilled field, and omitting it would make "none" unexpressible.
   *  The backend 422s a name that does not match one of the page's bindings. */
  gallery_name: string | null;
  /** The add-on's page id, or null. Explicit like gallery_name: "no add-on" is a decision
   *  the save must be able to make. */
  addon_page_id: string | null;
}
export interface ServiceWrite extends SellableWriteBase {
  sellable_kind: "service";
  bookable: "offered" | "paused";
}
export interface PhysicalGoodWrite extends SellableWriteBase {
  sellable_kind: "physical_good";
  inventory_units: number;
  sku?: string;
  gtin?: string;
}
export interface EventWrite extends SellableWriteBase {
  sellable_kind: "event";
  capacity: number;
  /** Omitted when unset, like every other optional — an unset state must store as an
   *  honest absence rather than as an empty string. */
  event_state?: string;
  /** ISO-8601 WITH an offset. A naive datetime is a 422 — assuming a zone would shift
   *  the event by hours on the one field where being wrong looks like real data. */
  starts_at: string;
  ends_at?: string;
}
export type SellableWrite = ServiceWrite | PhysicalGoodWrite | EventWrite;

/**
 * Read a sellable for the EDITOR — always with `?preview=1`.
 *
 * That flag is what makes a 404 unambiguous. Without it the published-only read hides an
 * EXISTING row on a draft page, so the editor cannot tell "not a sellable" from "a draft
 * sellable" and shows a blank form over real data — the exact defect E7 shipped and had
 * to retrofit (ECOM-E1a). With it, a 404 means there is genuinely no row, draft or not.
 *
 * The status is returned rather than swallowed: a network failure (status 0) is "we do not
 * know", which must NOT be treated as "no row" — that would blank a form over live data.
 */
export async function fetchSellableForEditor(
  pageId: string,
): Promise<{ status: number; read: SellableRead | null }> {
  try {
    const res = await workbenchFetch(`${BASE}/sellables/${pageId}?preview=1`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return { status: res.status, read: null };
    return { status: res.status, read: (await res.json()) as SellableRead };
  } catch {
    return { status: 0, read: null };
  }
}

/** A node of the pitch — core's `SectionBlock["content"]` element type, so the pitch and a
 *  Section body are the same prose, edited by the same tool and rendered by the same code. */
export type PitchNode = NonNullable<SectionBlock["content"]>[number];

/** PUT the whole variant set (BACKLOG-0177; the API is ECOM-FRESH-M2g's). `[]` removes every
 *  variant. A 422 is the API's own sentence — the set cap, a mismatched set, a duplicated
 *  combination, a count on a service — surfaced verbatim at the section (PQ-12). */
export async function putVariants(
  pageId: string,
  variants: VariantWriteRow[],
  decorations: VariantsDecorations = { option_values: [], price_only_key: null },
): Promise<WriteResult> {
  try {
    const body = { variants, ...decorations };
    const res = await workbenchFetch(
      `${BASE}/sellables/${pageId}/variants`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) return { ok: true, fieldErrors: {}, message: "" };
    if (res.status === 422) {
      const payload = (await res.json().catch(() => ({}))) as {
        detail?: unknown;
        error?: { message?: string };
      };
      const detail = Array.isArray(payload.detail) ? payload.detail : [];
      const first = detail[0] as { msg?: string } | undefined;
      const msg = first?.msg?.replace(/^Value error, /, "") ?? payload.error?.message;
      return { ok: false, fieldErrors: {}, message: msg ? `Not saved — ${msg}.` : "Not saved — the variants are not valid." };
    }
    if (res.status === 401) return SESSION_EXPIRED;
    return { ok: false, fieldErrors: {}, message: `Not saved — the server said ${res.status}.` };
  } catch {
    return { ok: false, fieldErrors: {}, message: "Not saved — the server could not be reached." };
  }
}

export interface VariantWriteRow {
  option_1_key: string;
  option_1_value: string;
  option_2_key: string | null;
  option_2_value: string | null;
  price_cents: number | null;
  count_available: number | null;
}

/** ECOM-VAR-01 — one value's decorations on the whole-set write. */
export interface OptionValueWrite {
  key: string;
  value: string;
  image_media_id: string | null;
  price_delta_cents: number;
}

/** ECOM-VAR-01 — the other half of the whole-set write: the decorations and the name of the
 *  price-only set (null = every set counts). Replaced wholesale with the rows. */
export interface VariantsDecorations {
  option_values: OptionValueWrite[];
  price_only_key: string | null;
}

/** The merchant's commerce words (BACKLOG-0180). */
/** One promise on the trust strip (BACKLOG-0195): a caption; the mark is the brand's. */
export interface TrustStripItem {
  caption: string;
}
export const TRUST_STRIP_MAX_ITEMS = 6;
export const TRUST_STRIP_CAPTION_MAX = 40;

export interface CommerceConfigRead {
  paid_line: string | null;
  paid_line_effective: string;
  paid_line_default: string;
  receipt_emailed: boolean; // 0314: false = no sending key; paid_line_effective is the no-claim line
  trust_strip: TrustStripItem[];
  /** The strip's own mark — a media id, or null → the site's icon mark (ecom15). */
  trust_strip_mark_media_id: string | null;
}

/** The shop-level words a product page renders — PUBLIC (`GET /storefront`). */
export interface StorefrontRead {
  trust_strip: TrustStripItem[];
  /** The strip mark's serve URL, or null → the site's icon mark. */
  trust_strip_mark_url: string | null;
  /** BACKLOG-0197 — the live free-shipping line as the shop says it ("$150"), or null. */
  free_shipping_over_display: string | null;
  /** BACKLOG-0220 — the band a ONE-item order pays, in cents; null with no bands. */
  one_item_shipping_cents: number | null;
  free_over_cents: number | null;
  /** BACKLOG-0220b — the rate card as checkout charges it: per ORDER, by physical item count. */
  shipping_bands: { min_items: number; max_items: number | null; cents: number }[];
  /** The shop's shipping-and-returns statement, verbatim; null = not stated. */
  ships_to_country: string | null;
  return_policy_category: ReturnPolicyCategory | null;
  return_days: number | null;
  returns_path: string | null;
  gift_offered?: boolean; // BACKLOG-0325: the drawer offers "Gift?" only when true
  gift_placeholder?: string; // BACKLOG-0370: the card box's placeholder (the default when unset)
}

/** The product page's read of the shop's strip, server-side through `ctx.apiFetch`. A failed
 *  read renders no strip — the page never 500s over the merchant's captions. */
export async function fetchStorefront(apiFetch: ModuleApiFetch): Promise<StorefrontRead | null> {
  try {
    const res = await apiFetch("/api/modules/ecom/storefront");
    if (!res.ok) return null;
    return (await res.json()) as StorefrontRead;
  } catch {
    return null;
  }
}

/** PUT the strip alone — `paid_line` omitted so the paid-line form's words stay (the server
 *  applies each field only when present). `[]` clears the strip; `mark` undefined leaves the
 *  strip's mark as it is, null clears it. */
export async function putTrustStrip(
  items: TrustStripItem[],
  mark?: string | null,
): Promise<WriteResult & { read?: CommerceConfigRead }> {
  try {
    const res = await workbenchFetch(`${BASE}/config`, {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(
        mark === undefined ? { trust_strip: items } : { trust_strip: items, trust_strip_mark_media_id: mark },
      ),
    });
    if (res.ok) return { ok: true, fieldErrors: {}, message: "", read: (await res.json()) as CommerceConfigRead };
    if (res.status === 422) {
      return {
        ok: false,
        fieldErrors: {},
        message: `Not saved — up to ${TRUST_STRIP_MAX_ITEMS} promises, each ${TRUST_STRIP_CAPTION_MAX} characters at most.`,
      };
    }
    if (res.status === 401) return SESSION_EXPIRED;
    return { ok: false, fieldErrors: {}, message: `Not saved — the server said ${res.status}.` };
  } catch {
    return { ok: false, fieldErrors: {}, message: "Not saved — the network dropped the request." };
  }
}

export async function fetchCommerceConfig(): Promise<CommerceConfigRead | null> {
  try {
    const res = await workbenchFetch(`${BASE}/config`, { headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as CommerceConfigRead;
  } catch {
    return null;
  }
}

export async function putCommerceConfig(paidLine: string): Promise<WriteResult & { read?: CommerceConfigRead }> {
  try {
    const res = await workbenchFetch(
      `${BASE}/config`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ paid_line: paidLine }),
      },
    );
    if (res.ok) return { ok: true, fieldErrors: {}, message: "", read: (await res.json()) as CommerceConfigRead };
    if (res.status === 422) return { ok: false, fieldErrors: {}, message: "Not saved — the line is too long (400 characters at most)." };
    if (res.status === 401) return SESSION_EXPIRED;
    return { ok: false, fieldErrors: {}, message: `Not saved — the server said ${res.status}.` };
  } catch {
    return { ok: false, fieldErrors: {}, message: "Not saved — the server could not be reached." };
  }
}

/** The fold write — the pitch and the product gallery (v0.9.83 item 2). */
export interface FoldWrite {
  pitch: PitchNode[];
  gallery_name: string | null;
}

/** PUT the fold alone — its own endpoint so the Sellable tab's band and the Commerce tab's
 *  whole-record save never restate each other's fields. `pitch: []` clears the pitch;
 *  `gallery_name: null` clears the gallery. */
export async function putFold(pageId: string, body: FoldWrite): Promise<WriteResult> {
  try {
    const res = await workbenchFetch(
      `${BASE}/sellables/${pageId}/fold`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) return { ok: true, fieldErrors: {}, message: "" };
    if (res.status === 422) {
      const payload = (await res.json().catch(() => ({}))) as { detail?: unknown };
      const fieldErrors = fieldErrorsFrom(payload.detail);
      return {
        ok: false,
        fieldErrors,
        message: fieldErrors.gallery_name
          ? "Not saved — that gallery is not in the site's registry."
          : "Not saved — the pitch is not valid.",
      };
    }
    if (res.status === 401) return SESSION_EXPIRED;
    return { ok: false, fieldErrors: {}, message: `Not saved — the server said ${res.status}.` };
  } catch {
    // Same posture as putSellable: an unreachable server is a stated failure, never a silent no-op.
    return { ok: false, fieldErrors: {}, message: "Not saved — the server could not be reached." };
  }
}

export interface WriteResult {
  ok: boolean;
  /** Backend field name → message, from a 422. Anchored on the field, never a bare toast. */
  fieldErrors: Record<string, string>;
  /** The form-level message for what cannot be attributed to a field. */
  message: string;
}

/** FastAPI's 422 body → a field-name-keyed map. `loc` is ["body", "<field>"]; anything
 *  shallower (a whole-body discriminator failure) has no field to anchor to. */
function fieldErrorsFrom(detail: unknown): Record<string, string> {
  if (!Array.isArray(detail)) return {};
  const out: Record<string, string> = {};
  for (const item of detail) {
    const loc = (item as { loc?: unknown[] }).loc;
    const msg = (item as { msg?: string }).msg;
    if (!Array.isArray(loc) || typeof msg !== "string") continue;
    const field = loc[loc.length - 1];
    if (typeof field === "string" && field !== "body") out[field] = msg;
  }
  return out;
}

export async function putSellable(
  pageId: string,
  body: SellableWrite,
): Promise<WriteResult> {
  try {
    const res = await workbenchFetch(
      `${BASE}/sellables/${pageId}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) return { ok: true, fieldErrors: {}, message: "" };

    if (res.status === 422) {
      const payload = (await res.json().catch(() => ({}))) as {
        detail?: unknown;
      };
      const fieldErrors = fieldErrorsFrom(payload.detail);
      return {
        ok: false,
        fieldErrors,
        message:
          Object.keys(fieldErrors).length > 0
            ? "Not saved — check the highlighted fields."
            : "Not saved — the commerce details are not valid.",
      };
    }
    if (res.status === 401) return SESSION_EXPIRED;
    return {
      ok: false,
      fieldErrors: {},
      message: `Not saved — the server said ${res.status}.`,
    };
  } catch {
    // A failed save must be LOUD. The author must never believe work was stored that
    // wasn't, so an unreachable server is a stated failure, not a silent no-op.
    return {
      ok: false,
      fieldErrors: {},
      message: "Not saved — the server could not be reached.",
    };
  }
}

/** Remove a page's commerce extension. The PAGE survives — this is "stop selling this". */
export async function deleteSellable(pageId: string): Promise<boolean> {
  try {
    const res = await workbenchFetch(`${BASE}/sellables/${pageId}`, {
      method: "DELETE",
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── The console list (M2d) ───────────────────────────────────────────────────────────
// Composes CORE's page list/create with the module's own sellable_ext read/write. No
// data-model change — this moves where a sellable is MANAGED, not what it is.

/** A console row. `priceDisplay`/`stockLabel` come from the sellable_ext read; the rest
 *  from the core page. A child page with no extension yet reads as "Not set up yet" —
 *  an honest state, never a blank cell (PQ-5). */
export interface SellableListRow {
  pageId: string;
  slug: string;
  title: string;
  status: string;
  /** The facet, or null for a child page that is not (yet) a sellable. */
  kind: "service" | "physical_good" | "event" | null;
  thumbUrl: string | null;
  priceDisplay: string | null;
  stockLabel: string;
}

/** Slim core page as GET /api/pages returns it. Declared locally so this file stays free
 *  of core's generated types (the module posture — module endpoints are not in the core
 *  OpenAPI spec, and the module must not depend on core's). */
interface CorePageLite {
  id: string;
  slug: string;
  title: string;
  status: string;
  parent_slug: string | null;
  /** The page's AUTHORED cover, as the Page tab writes it. Carried on the flat page
   *  list, so the console gets every row's thumbnail from the list it already fetched. */
  thumbnail_media_id: string | null;
}

/** A media id is UUID-shaped or it is not a media id. The check is here, at the edge,
 *  because this value is interpolated into a URL that the browser then requests: a
 *  non-UUID id reaching that template builds a request we never meant to make. The
 *  backend's own card resolver guards the same way and skips a non-UUID media_id, so
 *  this mirrors a rule that already exists rather than inventing one. */
const MEDIA_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A console thumbnail's src, or null when the page has no authored cover.
 *  `w=300` is the SMALLEST member of the server's `ALLOWED_VARIANT_WIDTHS`
 *  (300/400/600/900/1600) — a width outside that set is silently served uncropped at
 *  full size, so the number is not free-choice. */
function thumbSrc(mediaId: string | null): string | null {
  if (!mediaId || !MEDIA_ID_RE.test(mediaId)) return null;
  return `/api/media/${mediaId}?w=300`;
}

async function getCoreJson<T>(path: string): Promise<T> {
  const res = await workbenchFetch(path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`core API ${path} → ${res.status}`);
  return (await res.json()) as T;
}

/**
 * The admin stock label. This is the CATALOGUE-SCALE question the console exists to
 * answer (AC-M2d.01b): "what is out of stock or not set up?" across everything at once,
 * which no per-page tab can show.
 *
 * Note it is deliberately NOT the public availability string. The page is quiet when
 * stock is comfortable (a scarcity cue is signal, a health badge is noise) — but the
 * OWNER scanning a catalogue needs the count precisely when it is healthy. Different
 * audience, different honest answer; both derive from the same stored number.
 */
export function stockLabel(read: SellableRead | null): string {
  if (read === null) return "Not set up yet";
  // A SERVICE has no count to state — it is booked, not stocked — so the column reads a
  // plain dash rather than inventing a number or a word (John, 2026-08-03). NB this also
  // drops the offered/paused distinction from THIS column; availability is the page's
  // own field, and the Status badge still says whether the item is live.
  if (read.sellable_kind === "service") return "—";
  // COUNTS, not sentences (John, 2026-08-03). The header already says "Stock", so
  // "24 in stock" said it twice; a column of bare numbers also compares down the page,
  // which a column of sentences does not. Zero is a count and reads as one — the row it
  // matters most on is the one that is out.
  if (read.sellable_kind === "event") {
    // Whether the date has passed is the page's derivation, not a second opinion
    // computed here — one clock, one answer.
    return String(read.capacity);
  }
  return String(read.inventory_units);
}

/**
 * Every sellable under the pillar, as console rows. Lists the pillar's child pages (core
 * API), then reads each one's extension + thumbnail.
 *
 * An N+1 per sellable — acceptable for a small-business catalogue and deliberately NOT
 * optimised yet; a dedicated list endpoint is the fix when a catalogue grows large, and
 * it is named here so the cost is a known choice rather than a discovery. Drafts are
 * INCLUDED: the editor manages drafts, and the reads pass `?preview=1` for that reason.
 */
export async function fetchSellableRows(
  pillarSlug: string,
): Promise<SellableListRow[]> {
  const pages = await getCoreJson<CorePageLite[]>("/api/pages");
  const children = pages.filter((p) => p.parent_slug === pillarSlug);
  return Promise.all(
    children.map(async (c) => {
      const ext = await fetchSellableForEditor(c.id);
      return {
        pageId: c.id,
        slug: c.slug,
        title: c.title,
        status: c.status,
        kind: ext.read?.sellable_kind ?? null,
        thumbUrl: thumbSrc(c.thumbnail_media_id),
        priceDisplay: ext.read?.price_display ?? null,
        stockLabel: stockLabel(ext.read),
      };
    }),
  );
}

/**
 * The shop's order (BACKLOG-0194): the FULL sibling order of the pillar's children, as the
 * Pages tab submits it — `PUT /api/pages/order` scoped to the shop pillar (the endpoint
 * resolves a module pillar for exactly this: its console owns that surface, ADR-0047).
 * `/shop` and the product feed already read `sort_order`; nothing wrote it for a product.
 * Resolves to the server's verdict; the caller reloads the list from it — never optimistic.
 */
export async function putShopOrder(pillarSlug: string, order: string[]): Promise<WriteResult> {
  try {
    const res = await workbenchFetch("/api/pages/order", {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ parent_slug: pillarSlug, order }),
    });
    if (res.ok) return { ok: true, fieldErrors: {}, message: "" };
    if (res.status === 401) return SESSION_EXPIRED;
    if (res.status === 422) {
      const payload = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, fieldErrors: {}, message: payload.error?.message ?? "Not reordered — the server refused the order." };
    }
    return { ok: false, fieldErrors: {}, message: `Not reordered — the server said ${res.status}.` };
  } catch {
    return { ok: false, fieldErrors: {}, message: "Not reordered — the network dropped the request." };
  }
}

function uniqueSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

/**
 * `+Sellable` — create the child page, seed a valid placeholder extension, and return the
 * new slug so the console can navigate straight into its editor.
 *
 * Under the hood this is exactly the existing page-create plus the M2d write; only the
 * ENTRY POINT is the console. The placeholder is a physical good at price 0 with 0 on
 * hand — values that pass the union so the row lists honestly from the first moment
 * ("Out of stock", "$0.00") rather than appearing as a half-made thing. The author
 * replaces them in the Commerce tab.
 */
export async function createSellable(pillarSlug: string): Promise<string> {
  const slug = `untitled-sellable-${uniqueSuffix()}`;
  const pageRes = await workbenchFetch("/api/pages", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      slug,
      title: "Untitled sellable",
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: pillarSlug,
      under_module_pillar: true,
    }),
  });
  if (!pageRes.ok) {
    throw new Error(
      `Could not create the sellable page (HTTP ${pageRes.status}).`,
    );
  }
  const page = (await pageRes.json()) as { id: string; slug: string };
  const put = await putSellable(page.id, {
    sellable_kind: "physical_good",
    brand: null,
    price_cents: 0,
    currency: "USD",
    gallery_name: null,
    addon_page_id: null,
    inventory_units: 0,
  });
  if (!put.ok) throw new Error(put.message);
  return page.slug;
}

// ── Checkout (ECOM-FRESH-M3b) ────────────────────────────────────────────────────────
// These run in the BROWSER on a public page, so plain `fetch` — no session, no auth. The
// types mirror `backend/schemas.py` exactly; module endpoints are not in the core OpenAPI
// spec, so this file IS the contract on this side and drifts only if someone lets it.

export interface CheckoutLineResult {
  page_id: string;
  title: string;
  slug: string;
  sellable_kind: string;
  quantity: number;
  unit_price_cents: number;
  unit_price_display: string;
  line_total_cents: number;
  line_total_display: string;
  variant: { key: string; value: string }[];
}

/** The recorded, UNPAID transaction. `state` is `pending_payment` and the UI says so —
 *  M4 attaches payment, and calling it an order before money moves would be a lie. */
export interface CheckoutResult {
  transaction_id: string;
  /** BACKLOG-0168 — the receipt's and the Orders tab's reference. Render it; never derive one. */
  number: string;
  state: string;
  currency: string;
  subtotal_cents: number;
  subtotal_display: string;
  shipping_cents: number;
  shipping_display: string;
  tax_cents: number;
  /** NULL when there is no tax to show: render NO tax row, not "$0.00", which would read as
   *  "no tax is due here" — a claim about this buyer's tax position the shop has not earned. */
  tax_display: string | null;
  /** ecom08 — what the coupon did. `discount_display` is null when no code took anything
   *  off (no "−$0.00" row); `shipping_waived` is why a shipping line can read "Free". */
  discount_cents: number;
  discount_display: string | null;
  coupon_code: string | null;
  shipping_waived: boolean;
  /** BACKLOG-0197 — WHY the line is zero: the shop's free-over line, or the buyer's code. */
  shipping_waived_reason: "threshold" | "coupon" | null;
  total_cents: number;
  total_display: string;
  lines: CheckoutLineResult[];
  /** 0180: the paid ending, verbatim. 0314: `receipt_emailed` false drops "Sending to". */
  paid_line: string;
  receipt_emailed: boolean;
  is_gift?: boolean; // 0325 (S4 review #2): what was RECORDED; `sentGift` reads it, never the box
}

export interface RecognitionResult {
  greeting_name: string | null;
  shipping: {
    name: string;
    line1: string;
    line2: string | null;
    city: string;
    region: string | null;
    postal_code: string;
    country: string;
  } | null;
}

export interface CheckoutFailure {
  ok: false;
  /** The backend's stable `error.code`; null with no envelope (network, or FastAPI's 422). */
  code: string | null;
  /** 0: the request never reached the server; the UI says so rather than blaming the shop. */
  status: number;
  /** The server's own sentence, if any: verbatim where the reason is server-side (a coupon). */
  message: string | null;
  fieldErrors?: Record<string, string>; // 0331: FastAPI's 422, by field (`fieldErrorsFrom`)
}

export type CheckoutOutcome = ({ ok: true } & CheckoutResult) | CheckoutFailure;

/** Submit the cart. Never throws: every outcome is a value the caller renders (DOD-5). */
export async function postCheckout(body: unknown): Promise<CheckoutOutcome> {
  try {
    const res = await fetch(`${BASE}/checkout`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = (await res.json()) as CheckoutResult;
      return { ok: true, ...data };
    }
    const payload = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
      detail?: unknown;
    };
    return {
      ok: false,
      code: payload.error?.code ?? null,
      status: res.status,
      message: payload.error?.message ?? null,
      fieldErrors: fieldErrorsFrom(payload.detail),
    };
  } catch {
    return { ok: false, code: null, status: 0, message: null };
  }
}

/**
 * Ask whether THIS DEVICE is known. No parameters, by design.
 *
 * The token is an HttpOnly cookie the browser attaches itself — there is nothing for this
 * function to pass, and that is the point: recognising a buyer by a typed email would be an
 * enumeration oracle (ADR-0057 §5). A 204 means "not recognised" and is entirely ordinary.
 */
export async function getRecognition(): Promise<RecognitionResult | null> {
  try {
    const res = await fetch(`${BASE}/recognition`, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    if (res.status !== 200) return null;
    return (await res.json()) as RecognitionResult;
  } catch {
    // Recognition is a convenience. If it fails, the buyer types their address — exactly
    // as a new device does. It must never block a sale.
    return null;
  }
}

// ── Payment (ECOM-FRESH-M4) and the hold's release (BACKLOG-0369): `payment-api.ts` ──────────
export * from "./payment-api";

// ── Sales tax configuration (ecom06) ────────────────────────────────────────────────────
//
// EDITOR-ONLY on both sides. There is no public read of the rate table: the tax on an order is
// computed server-side and arrives with the recorded transaction, and publishing the rates
// would invite a client-side "estimate" that disagrees with what the card is actually charged.

export interface TaxRate {
  /** Two-letter state code, upper case. */
  state: string;
  /** Thousandths of a percent — 5750 is 5.750%. See `tax-format.ts`. */
  physical_rate_millipercent: number;
  event_rate_millipercent: number;
  shipping_taxable: boolean;
}

export interface TaxConfig {
  enabled: boolean;
  /** Per-category switches (ecom06). Both default true server-side; an older client that
   *  omits them cannot silently stop a shop collecting. */
  goods_enabled: boolean;
  events_enabled: boolean;
  rates: TaxRate[];
}

export async function fetchTaxConfig(): Promise<TaxConfig> {
  const res = await workbenchFetch(`${BASE}/tax`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as TaxConfig;
}

/** The WHOLE configuration, replaced. A partial write cannot express removing a state, and a
 *  merchant who stops filing in a jurisdiction has to be able to say so. */
export function putTaxConfig(body: TaxConfig): Promise<ConfigSave<TaxConfig>> {
  return putConfig<TaxConfig>(
    "/tax",
    body,
    "Not saved — check the rates you entered.",
  );
}

// ── Shipping tiers (ecom08) ──────────────────────────────────────────────────────────────
//
// EDITOR-ONLY, like the tax table: shipping is computed server-side and arrives with the order.

export interface ShippingTier {
  /** Inclusive bounds on the count of physical items; `max_items` null = open-ended. */
  min_items: number;
  max_items: number | null;
  cents: number;
}

export interface ShippingConfig {
  tiers: ShippingTier[];
  /** BACKLOG-0197 — the order value (cents) at which shipping is waived; null = none. Judged
   *  at the till on the DISCOUNTED value of the physical goods. Written WITH the tiers. */
  free_over_cents: number | null;
  /** BACKLOG-0220 — what a product's Offer may state (ISO alpha-2; null = not stated). */
  ships_to_country: string | null;
  return_policy_category: ReturnPolicyCategory | null;
  /** The return window, for `finite` only. */
  return_days: number | null;
  /** The site path of the page that states the policy ("/shipping-returns"). */
  returns_path: string | null;
  gift_enabled?: boolean; // BACKLOG-0325: the handwritten gift card offer; off by default
  gift_placeholder?: string | null; // BACKLOG-0370: the shop's words; null = the default
}

/** schema.org's MerchantReturnPolicy categories, by their plain names. */
export type ReturnPolicyCategory = "finite" | "unlimited" | "not_permitted";

export async function fetchShippingConfig(): Promise<ShippingConfig> {
  const res = await workbenchFetch(`${BASE}/shipping`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as ShippingConfig;
}

export type ConfigSave<T> =
  | { ok: true; config: T }
  | { ok: false; message: string };

async function putConfig<T>(
  path: string,
  body: unknown,
  fallback: string,
): Promise<ConfigSave<T>> {
  try {
    const res = await workbenchFetch(
      `${BASE}${path}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (res.ok) return { ok: true, config: (await res.json()) as T };
    if (res.status === 422 || res.status === 409) {
      // The server's sentence names the actual problem (the gap, the overlap, the code that
      // appears twice); our own generic text would discard the one line that says what to do.
      const payload = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      return { ok: false, message: payload.error?.message ?? fallback };
    }
    if (res.status === 401) return { ok: false, message: SESSION_EXPIRED.message };
    return { ok: false, message: `Not saved — the server said ${res.status}.` };
  } catch {
    // A failed save must be LOUD: a merchant who believes a tier was stored that was not
    // discovers it as a buyer's refused checkout.
    return {
      ok: false,
      message: "Not saved — the server could not be reached.",
    };
  }
}

/** The WHOLE table, replaced and validated as a set — a gap or overlap comes back named. */
export function putShippingConfig(
  body: ShippingConfig,
): Promise<ConfigSave<ShippingConfig>> {
  return putConfig<ShippingConfig>(
    "/shipping",
    body,
    "Not saved — check the tiers you entered.",
  );
}

// ── Coupons (ecom08) ─────────────────────────────────────────────────────────────────────

export type CouponKind = "amount" | "percent" | "none";

export interface Coupon {
  code: string;
  kind: CouponKind;
  /** Cents for `amount`; basis points for `percent` (1000 = 10.00%); 0 for `none`. */
  value: number;
  free_shipping: boolean;
  active_from: string | null;
  active_to: string | null;
  max_uses: number | null;
  enabled: boolean;
  /** Settled payments that used the code — read-only, kept across saves. */
  uses: number;
}

export interface Coupons {
  coupons: Coupon[];
}

export async function fetchCoupons(): Promise<Coupons> {
  const res = await workbenchFetch(`${BASE}/coupons`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Coupons;
}

/** The whole list, replaced, keyed on code. `uses` is never sent; a surviving code keeps it. */
export function putCoupons(
  coupons: Omit<Coupon, "uses">[],
): Promise<ConfigSave<Coupons>> {
  return putConfig<Coupons>(
    "/coupons",
    { coupons },
    "Not saved — check the codes you entered.",
  );
}

// ── The priced storefront list (ecom09) ──────────────────────────────────────────────────

export interface SellableListItem {
  slug: string;
  /** The sellable's page id — the cart line's identity (`data-page-id` on the buy wrapper),
   *  so the storefront card can add to the cart without a second read (M10 refinement). */
  page_id: string;
  sellable_kind: string;
  price_cents: number;
  price_display: string;
  /** True when variants carry different prices and `price_display` is the lowest. */
  from_price: boolean;
  /** schema.org availability — `InStock`, `SoldOut`, … — as the page derives it. */
  availability: string;
  /** The page's own sentence for a not-in-stock state ("Out of stock", "This event has
   *  passed", "Unavailable"); null when healthy. The card says THIS, never its own guess. */
  availability_display: string | null;
  /** Variants: a card cannot add one blind, so its action is the page ("Choose options"). */
  has_variants: boolean;
  max_qty: number | null; // the cart's ceiling (inventory / capacity); null for a service
  rating_average?: number | null; // the page's reviews feed rating; both null when none
  rating_count?: number | null;
  starts_at?: string; // BACKLOG-0557 (SH1): an event's moment and card line; absent otherwise
  starts_at_display?: string;
  starts_at_unzoned?: boolean;
}

export interface SellableList {
  items: SellableListItem[];
}

/** Narrow the untyped `indexData` core hands the mount back into the module's own shape. */
export function asSellableList(data: unknown): SellableList | null {
  if (
    !data ||
    typeof data !== "object" ||
    !Array.isArray((data as SellableList).items)
  ) {
    return null;
  }
  return data as SellableList;
}
