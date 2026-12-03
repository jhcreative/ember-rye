/**
 * The Feeds editor's row model and its two mappers — stored binding → form row
 * (`seedFeedRow`) and form row → PUT body (`feedRowToBinding`).
 *
 * Extracted from `routes/workbench.$slug.tsx` (BACKLOG-0173) for the same reason
 * `feed-completeness` was: the route is not reachable from vitest (scss, `+types`, the
 * module registry), so the mappers had no test, and a field the row did not carry —
 * the static feed's `meta` envelope — was dropped on load and never written on save.
 * Rockstar's six imported review feeds carried a declared rating summary; one press of
 * Save on the Feeds tab erased it, with `source` and `business_name`. A filter cannot
 * 422, and a mapper that forgets a key is a filter.
 *
 * Both the page editor and the site-level registry (`SiteFeedsForm`) map through here.
 * The round-trip test beside this file is the gate: a full binding loads and saves back
 * byte-identical.
 */
import type { components } from "./api/types.gen";
import type { PageRead } from "./api.server";

// FEEDS-03b — a static feed's records are author-supplied. The reviews type carries
// the canonical review fields; strings are form-friendly ("" = unset → omitted on save).
export type ReviewRow = {
  author_name: string;
  rating: number;
  text: string;
  published_at: string; // "" = none (optional)
  source_url: string; // "" = none — optional click-out link (renders a "Source" link)
  image_url: string; // "" = none — optional author image (card falls back to initials)
};

// A static feed's record is a flat map of JSON scalars (form inputs → strings; rating →
// number). Kept JSON-safe (no `unknown`) so the form value stays a valid submit target.
export type FeedRecordValue = string | number | boolean | null;
export type FeedRecord = Record<string, FeedRecordValue>;

export type FeedKind = "rss" | "static" | "module";
// Display format for a static feed — extensible (testimonials, … land here).
// 'reviews' was the first first-class format, 'events' the second (FEEDS-05);
// 'custom' is the handlebars catch-all.
export type FeedType = "reviews" | "events" | "custom";

// One feed binding in the master form. `kind` discriminates: an rss feed uses `url`;
// a static feed uses `feed_type` + `records`; a module feed (FEEDS-03d) uses
// `module_key` + `feed_ref` (items come from an installed module's provider). Fields not
// relevant to a kind stay empty and are dropped on save.
export type FeedRow = {
  name: string;
  title: string; // human-facing display title ("" = none); distinct from the slug `name`
  kind: FeedKind;
  url: string; // rss; "" for static/module
  count: number;
  // FEEDS-02b — the per-feed item composer's template (author HTML/CSS). "" = unset
  // (the render falls back to the built-in default item markup).
  item_html: string;
  item_css: string;
  // FEEDS-03b (static) — meaningful only when kind === "static".
  feed_type: FeedType;
  // The static feed's ENVELOPE (BACKLOG-0173): provenance (`source`, `business_name`,
  // `profile_url`, `fetched_at`) and the declared `rating_summary` the schema.org emitter
  // and the product card read. The form carries it OPAQUE — no control binds to it, it is
  // never hand-edited (John, 2026-07-11: a hand-maintained aggregate is too brittle). It
  // arrives from an importer (the BigCommerce/Google Places paths write one) and must
  // survive every load→save round-trip untouched; before 0173 the row had no field for it,
  // so an ordinary Save on the Feeds tab wiped it. null = the feed has none.
  meta: StaticFeedMeta | null;
  // Open records, mirroring the backend `list[dict]`. Each editor (reviews / custom)
  // owns its own view mapping over these; the form stores + saves them verbatim.
  records: FeedRecord[];
  // FEEDS-03d (module) — meaningful only when kind === "module": the installed module
  // and the feed it declares. "" for rss/static.
  module_key: string;
  feed_ref: string;
  // FEEDS-03d scope — "" means the whole feed. Empty string rather than null so the row
  // binds to a <Select> cleanly; it is normalised back to null at the binding edge, where
  // "no narrowing" is the ABSENCE of a value, not a value.
  scope: string;
  // BACKLOG-0301 — the server's stamp, or a local one on a row added in this view. Ordering
  // only: `feedRowToBinding` never sends it. Absent on a row that predates 0301.
  created_at?: string;
};

// A stored binding as the page (or the site registry) returns it — the union the row seeds
// from and saves back to. `SiteSettingsRead["feeds"]` is the same union.
type StoredFeedBinding = NonNullable<PageRead["feeds"]>[number];
export type StaticFeedMeta = components["schemas"]["StaticFeedMeta"];

// A fresh feed row of the given kind — every field present so the form binds cleanly;
// the kind's irrelevant fields stay empty and are dropped on save.
export function blankFeedRow(kind: FeedKind, feedType: FeedType = "reviews"): FeedRow {
  return {
    name: "",
    title: "",
    kind,
    url: "",
    count: 5,
    item_html: "",
    item_css: "",
    feed_type: feedType,
    records: [],
    meta: null,
    module_key: "",
    feed_ref: "",
    scope: "",
  };
}

// A review is COMPLETE only when every field is filled — author AND text AND a rating (John,
// 2026-07-11: all review fields are mandatory to save). An incomplete review is dropped at
// save so a half-filled +Review never persists. For custom, a record saves if ANY value is set.
function isCompleteReviewRecord(rec: FeedRecord): boolean {
  return (
    !!String(rec.author_name ?? "").trim() &&
    !!String(rec.text ?? "").trim() &&
    Number(rec.rating) >= 1
  );
}

// The SAME record filter the save applies, but on a form FeedRow — used to re-baseline the
// editor after a save so an incomplete review that never persisted also disappears from the
// editor (not just from the DB on reload). Keeps "what you see" == "what saved".
export function cleanFeedRowRecords(f: FeedRow): FeedRow {
  if (f.kind !== "static") return f;
  const records =
    f.feed_type === "reviews"
      ? f.records.filter(isCompleteReviewRecord)
      : f.records.filter((rec) => Object.values(rec).some((v) => String(v ?? "").trim()));
  return { ...f, records };
}

/** A form's values in their SAVED shape: every feed's records cleaned as the save cleans them. */
export function cleanFeedsOf<T extends { feeds: FeedRow[] }>(values: T): T {
  return { ...values, feeds: values.feeds.map(cleanFeedRowRecords) };
}

// Seed a form FeedRow from a stored binding, kind-aware (FEEDS-03b/03d).
export function seedFeedRow(f: StoredFeedBinding): FeedRow {
  const base = {
    name: f.name,
    title: f.title ?? "",
    count: f.count ?? 5,
    item_html: f.item_html ?? "",
    item_css: f.item_css ?? "",
    feed_type: "reviews" as FeedType,
    records: [] as FeedRecord[],
    meta: null as StaticFeedMeta | null,
    url: "",
    module_key: "",
    feed_ref: "",
    scope: "",
    ...(f.created_at ? { created_at: f.created_at } : {}),
  };
  if (f.kind === "static") {
    return {
      ...base,
      kind: "static",
      feed_type: f.feed_type ?? "reviews",
      records: (f.records ?? []) as FeedRecord[],
      // Kept as stored, not normalised: what loads is what saves back (0173).
      meta: f.meta ?? null,
    };
  }
  if (f.kind === "module") {
    return {
      ...base,
      kind: "module",
      module_key: f.module_key,
      feed_ref: f.feed_ref,
      scope: f.scope ?? "",
    };
  }
  return { ...base, kind: "rss", url: f.url };
}

// A form FeedRow → the PUT-body binding, kind-aware. rss carries url; a static feed carries
// its feed_type + records + the envelope it loaded with. "" → omitted (honest null).
export function feedRowToBinding(f: FeedRow): Record<string, unknown> {
  const shared = {
    name: f.name.trim(),
    title: f.title.trim() ? f.title.trim() : undefined,
    count: f.count,
    item_html: f.item_html?.trim() ? f.item_html : undefined,
    item_css: f.item_css?.trim() ? f.item_css : undefined,
  };
  if (f.kind === "static") {
    // Drop empty entries so a blank +Review (or a wholly-blank custom row) never persists.
    const records =
      f.feed_type === "reviews"
        ? f.records.filter(isCompleteReviewRecord)
        : f.records.filter((rec) => Object.values(rec).some((v) => String(v ?? "").trim()));
    // `meta` goes back exactly as it came in — undefined when the feed has none, so a
    // feed that never had an envelope does not acquire a `meta: null` key on save.
    return {
      ...shared,
      kind: "static",
      feed_type: f.feed_type,
      records,
      meta: f.meta ?? undefined,
    };
  }
  if (f.kind === "module") {
    // A module feed carries just the module + declared feed it binds to (FEEDS-03d).
    return {
      ...shared,
      kind: "module",
      module_key: f.module_key,
      feed_ref: f.feed_ref,
      // "" → omitted: an unscoped feed stores no scope at all (honest null, not a blank).
      scope: f.scope.trim() ? f.scope.trim() : undefined,
    };
  }
  return { ...shared, kind: "rss", url: f.url.trim() };
}
