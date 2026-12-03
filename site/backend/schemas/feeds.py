"""Pydantic schemas for page feed bindings (Plan 1 — universal RSS reader).

A *feed binding* is the configuration the author types in the editor: a name to
reference in the HTML-editor loop, the source kind, the URL, and how many recent
items to show. Bindings live in `pages.feeds` (a jsonb list); the binding is the
*only* place a feed URL is stored, which is what lets the fetch endpoint refuse
caller-supplied URLs (SSRF defense — it resolves the URL from the page's binding,
never from the request).

Validation here is deliberately shape-only (no DNS): the scheme must be https and
the field lengths/ranges are bounded. The resolve-based SSRF guard
(`core/integrations/urlguard.assert_safe_public_url`) runs at fetch time, where
the check is load-bearing — doing a blocking DNS lookup inside request validation
would put network I/O on the request-parse path.

The output envelope schemas (`FeedItem`, `FeedData`) describe what the data
endpoint returns and what the loop exposes per item.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    field_validator,
    model_validator,
)

from core.integrations.urlguard import check_feed_url_shape, check_https
from core.pages import SLUG_REGEX
from core.registry_dates import RegistryRow

# Bound the per-page feed surface. A brochure page showing more than a handful of
# feeds is a smell, and an unbounded list would let one page fan out to many
# outbound fetches. Tunable, but a cap exists by design (PQ-3 / compute restraint).
MAX_FEEDS_PER_PAGE = 8

# The recent-item window the author picks in the editor. The ceiling is 100 (John,
# 2026-07-12 — a testimonials wall wants more than a single-digit count); the DEFAULT
# stays small so a new feed doesn't fan out a large render/token cost until the author
# deliberately raises it (PQ-1 token-budget discipline lives in the default, not the cap).
MIN_FEED_COUNT = 1
MAX_FEED_COUNT = 100
DEFAULT_FEED_COUNT = 9

# Per-feed item template bounds (FEEDS-02). The composer's HTML + CSS are author-authored
# and rendered raw — bounded so a binding can't carry an unbounded blob.
#
# SECURITY (SEC-01a): these templates are EDITOR-TIER content, gated by
# `core/content_privilege.py`. FEEDS-02 inherited ADR-0005's "admin-trusted markup"
# premise verbatim — a premise ADR-0026/0027 had ALREADY deleted by then (there were
# four roles by the time this shipped, not one operator). The result was a live
# `author`-reachable injection path: item_html → renderItem (template emitted
# verbatim; only the interpolated VALUES are escaped) → page-view.tsx
# `dangerouslySetInnerHTML`, and item_css → an inline `<style>` under a `style-src`
# that carries 'unsafe-inline'. Do not re-cite the admin-trust model here; it does not exist.
MAX_ITEM_TEMPLATE_LEN = 20000


# --- Typed-static-feed schemas (FEEDS-03, ADR-0033) --------------------------
# A `static` feed carries author-supplied records inline in the binding. A feed
# may DECLARE a type (`reviews`) that unlocks a canonical envelope + aggregate;
# a `custom` feed is just open records. The per-record schema (ReviewItem) is
# the import/normalize target and lands with 03b — here we define only what a
# STORED static binding needs: the envelope (StaticFeedMeta) and its aggregate.


class RatingSummary(BaseModel):
    """An aggregate rating over a review set → schema.org AggregateRating (03c).

    When DECLARED, never recomputed (PQ-5). A source's own aggregate (Google's 4.8 over
    27 reviews) is authoritative over *all* its reviews; recomputing it from an
    imported subset (5 of the 27) would misreport. `total_count` is the count the
    source declares, which may exceed the number of records actually imported —
    that divergence is the whole reason a declared summary is not derived.

    When a reviews feed declares NONE (the admin CSV upload writes no envelope), the
    readers derive one over the feed's own records at read time —
    `core.integrations.static.derive_rating_summary`, BACKLOG-0153 — because an
    undeclared feed has no superset: its records ARE the source. Nothing writes the
    derived value back here; a stored value on this model is always a declaration.
    """

    model_config = ConfigDict(extra="forbid")

    average: float = Field(..., ge=0, le=5, description="Mean rating, 0..5.")
    total_count: int = Field(
        ..., ge=0, description="Reviews the SOURCE declares (authoritative; not len(records))."
    )


class StaticFeedMeta(BaseModel):
    """The envelope of a typed static feed — everything but the records themselves.

    Mirrors the Google Places export envelope (the canonical Reviews shape): the
    provenance, the business it describes, and the declared aggregate. A per-record
    `source` inherits `meta.source` when omitted (one rule, both the pure-export and
    the assembled-multi-source cases) — that inheritance is applied at import (03b).
    """

    model_config = ConfigDict(extra="forbid")

    source: str = Field(
        ...,
        min_length=1,
        max_length=200,
        description="Provenance: 'google_places_api' | 'old_site' | 'email' | ...",
    )
    business_name: str | None = Field(default=None, max_length=200)
    profile_url: str | None = Field(default=None, max_length=2048, description="https")
    fetched_at: datetime | None = Field(
        default=None, description="When the source data was exported/assembled."
    )
    rating_summary: RatingSummary | None = Field(
        default=None, description="Declared aggregate → FeedData.aggregate → schema.org (03c)."
    )


class FeedField(BaseModel):
    """One templatable field a feed exposes: its token `name` and its `kind`.

    `kind` drives BOTH the composer chip (FEEDS-02b) and — load-bearing — the
    render-time ESCAPING (§6, 03c): every value is HTML-escaped by default, and
    only a `kind == "html"` field the backend has already sanitized may render raw.
    Reuses the FeedInspectField.kind vocabulary so the composer and the data
    envelope speak one language.
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., description="Token name, e.g. 'title' → {{title}} / a record key.")
    kind: Literal["text", "html", "url", "date", "image"] = Field(
        ...,
        description="Escaping + chip kind. 'text' escapes (default); 'html' is the one raw path.",
    )


class _FeedBindingBase(RegistryRow):
    """Fields common to every feed kind. Each concrete kind adds only what it needs
    (Pete: fewer parts, fewer failure modes).

    `name` is the identifier the author writes in the loop — `{{#feed.NAME}}`.
    Slug-shaped so it is safe to interpolate into the template-region marker and
    reads naturally (`news`, `events`, `reviews`).
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        ...,
        min_length=1,
        max_length=40,
        pattern=SLUG_REGEX,
        description="Identifier referenced in the HTML loop as {{#feed.NAME}}.",
        examples=["news"],
    )
    title: str | None = Field(
        default=None,
        max_length=120,
        description="Optional human-facing display title (e.g. a section heading at render). "
        "Distinct from `name`, which is the slug identifier.",
        examples=["Customer Reviews"],
    )
    count: int = Field(
        default=DEFAULT_FEED_COUNT,
        ge=MIN_FEED_COUNT,
        le=MAX_FEED_COUNT,
        description="Default recent-item window (1–100). A Feed block may override per placement.",
        examples=[5],
    )
    item_html: str | None = Field(
        default=None,
        max_length=MAX_ITEM_TEMPLATE_LEN,
        description=(
            "Per-feed single-item display template — author HTML (FEEDS-02), rendered once "
            "per item with the item's fields interpolated. The interpolated FEED VALUES are "
            "sanitized at render-time; the TEMPLATE itself is emitted verbatim, which is why "
            "it is raw-render content. **Requires the editor role or above** (SEC-01a) — a "
            "non-empty value from an `author` is 403 CONTENT_PRIVILEGE. None → the built-in "
            "default item markup is used."
        ),
    )
    item_css: str | None = Field(
        default=None,
        max_length=MAX_ITEM_TEMPLATE_LEN,
        description=(
            "Per-feed scoped CSS for the item template — author CSS (FEEDS-02), emitted into "
            "an inline <style>. **Requires the editor role or above** (SEC-01a); non-empty as "
            "`author` is 403 CONTENT_PRIVILEGE."
        ),
    )


class RssFeedBinding(_FeedBindingBase):
    """A feed fetched from a URL (FEEDS-01, unchanged). The one kind that reaches
    the network — SSRF-guarded at fetch time."""

    kind: Literal["rss"] = "rss"
    url: str = Field(
        ...,
        min_length=1,
        max_length=2048,
        description="Feed URL. Must be https. Resolved-IP SSRF check runs at fetch time.",
        examples=["https://bionicbloom.suite.accessnewswire.com/browse/rss"],
    )

    @field_validator("url")
    @classmethod
    def _https_only(cls, v: str) -> str:
        # Cheap, non-blocking shape check, on reads of stored rows too. The host rule
        # (0535) runs on WRITE only, in `schemas/feed_writes.py`; the resolve-based SSRF
        # guard runs at fetch time.
        return check_https(v)


# --- The `events` record contract (FEEDS-05) --------------------------------
# A typed feed is a PROMISE about record keys: the renderer and the JSON-LD emitter
# both read them, so they are written down once here rather than inferred twice.
#
#   title             text   → Event.name              REQUIRED (no name, no node)
#   start_date        date   → Event.startDate         REQUIRED (ISO 8601 w/ offset)
#   end_date          date   → Event.endDate
#   venue             text   → Event.location.name
#   address           text   → Event.location.address
#   is_virtual        bool   → VirtualLocation instead of Place
#   description_text  text   → Event.description
#   image             image  → Event.image             (instance media, never a hotlink)
#   event_url         url    → Event.url
#   tickets_url       url    → Event.offers.url
#   availability      text   → Event.offers.availability ("InStock" → schema.org URL)
#   sales_end_at      date   → Event.offers.availabilityEnds
#
# NOT in the contract, deliberately: `price` (Humanitix publishes none, and inventing
# one is the kind of flattering fiction PQ-5 exists to forbid) and `eventStatus` (we
# cannot observe a cancellation, so we never assert EventScheduled — see FEEDS-05).
#
# Every kind above is text/url/date/image, all ESCAPED — a typed static feed opens no
# raw-HTML path, exactly as `reviews` does not. `kind == "html"` stays RSS-only.


class StaticFeedBinding(_FeedBindingBase):
    """A feed whose items the author SUPPLIES — no fetch, no SSRF surface (SD-1).

    Records live inline in this binding (stored in `pages.feeds` jsonb, SD-5), each
    an open field-map whose keys are the templatable fields. A `feed_type` may
    switch on a canonical envelope + aggregate (`reviews`); `custom` is just open
    records. The record count is bounded (MAX_STATIC_ITEMS) so a binding can't carry
    an unbounded blob — the cap makes 'too big' a loud smell, not a silent memory
    sink; a dedicated static_feed_item table is the deferred answer past the cap.
    """

    kind: Literal["static"]
    feed_type: Literal["reviews", "events", "custom"] = Field(
        default="custom",
        description=(
            "Display format. 'reviews' unlocks the canonical envelope + schema.org Review "
            "(03c); 'events' emits schema.org Event (FEEDS-05); 'custom' = open records "
            "templated via the handlebars composer."
        ),
    )
    meta: StaticFeedMeta | None = Field(
        default=None,
        description="Envelope for a typed feed (reviews): provenance + declared aggregate.",
    )
    records: list[dict[str, object]] = Field(
        default_factory=list,
        description="Author-supplied records, ≤ MAX_STATIC_ITEMS. Keys are the templatable fields.",
    )

    @model_validator(mode="after")
    def _bound_records(self) -> StaticFeedBinding:
        # The cap is a runtime setting (one source of truth, overridable in tests),
        # so it is enforced here rather than as a static Field constraint. Over-cap
        # is a client error — the API edge maps the ValueError to 422 (03a.2).
        # Imported lazily so schema import never depends on settings construction.
        from core.config import get_settings

        cap = get_settings().MAX_STATIC_ITEMS
        if len(self.records) > cap:
            raise ValueError(
                f"static feed carries {len(self.records)} records; the cap is {cap} "
                f"(MAX_STATIC_ITEMS). Split the feed or raise the cap deliberately."
            )
        return self


# Module names match the scaffold's module-key charset (ADR-0029); a feed_ref is a
# slug the module declares, hyphen-friendly ("hair-care", "all-products").
MODULE_KEY_REGEX = r"^[a-z][a-z0-9_]*$"
MODULE_FEED_REF_REGEX = r"^[a-z][a-z0-9_-]*$"
# `facet:value` — the shape of a module feed's scope. Core does not know what facets exist
# (that is the module's vocabulary) but it DOES constrain the shape, so an opaque token can
# never carry a path, a wildcard, or whitespace into whatever the module does with it. The
# module still validates the halves it understands; this is the outer boundary.
MODULE_FEED_SCOPE_REGEX = r"^[a-z][a-z0-9_]*:[A-Za-z0-9][A-Za-z0-9_-]*$"


class ModuleFeedBinding(_FeedBindingBase):
    """A feed whose items come from an INSTALLED module's in-process provider (FEEDS-03d).

    No outbound fetch and no SSRF surface (SD-1, §9): the `ModuleFeedConnector` calls a
    provider function the module registered in-process — it never reaches the network.
    `module_key` names a module vendored into this instance (ADR-0029) that DECLARES this
    feed; `feed_ref` is one of that module's declared refs. A binding naming an unknown
    module/ref is rejected at save (422 UNKNOWN_MODULE_FEED, §5) — defense in depth mirroring
    the module-mode page's UNKNOWN_MODULE check.
    """

    kind: Literal["module"]
    module_key: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_KEY_REGEX,
        description="Installed module that declares this feed (ADR-0029 vendored module).",
        examples=["ecommerce"],
    )
    feed_ref: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_FEED_REF_REGEX,
        description="One of the module's declared feed refs (module.json `feeds[].ref`).",
        examples=["all-products"],
    )
    scope: str | None = Field(
        default=None,
        max_length=96,
        pattern=MODULE_FEED_SCOPE_REGEX,
        description=(
            "Optional narrowing WITHIN the feed — 'region:FL', 'service:mental-health'. "
            "Opaque to core: the module defines the vocabulary and parses it. Null means "
            "the whole feed ('All providers' is the ABSENCE of a scope, not a value)."
        ),
        examples=["region:FL", "service:mental-health"],
    )


# One configured feed on a page — a discriminated union on `kind`, stored in
# `pages.feeds` (jsonb). Adding a kind (module, 03d) is one member class + one
# registry branch; nothing else downstream changes (the seam's whole point).
#
# Kept a CLEAN discriminated union (no wrapping validator) so FastAPI emits a
# well-formed OpenAPI discriminator mapping. The legacy "default missing kind to
# rss" step is applied where it is actually needed — reading STORED jsonb, via
# validate_feed_binding below — not on the inbound API path, where a new binding
# always carries an explicit kind. (A BeforeValidator on the union corrupts the
# generated OpenAPI schema; the four OpenAPI-shape tests catch it.)
FeedBinding = Annotated[
    RssFeedBinding | StaticFeedBinding | ModuleFeedBinding,
    Field(discriminator="kind"),
]

# The union is an Annotated alias, not a BaseModel, so validate stored jsonb through
# this adapter (there is no FeedBinding.model_validate on an alias).
_ConcreteFeedBinding = RssFeedBinding | StaticFeedBinding | ModuleFeedBinding
_FEED_BINDING_ADAPTER: TypeAdapter[_ConcreteFeedBinding] = TypeAdapter(FeedBinding)


def validate_feed_binding(raw: object) -> _ConcreteFeedBinding:
    """Validate one STORED binding into its concrete kind, defaulting legacy → rss.

    Backward compatibility (load-bearing, ADR-0033 §2): bindings stored by FEEDS-01
    predate an explicit `kind`. A stored dict with a missing/empty `kind` is defaulted
    to `rss` here so it validates into `RssFeedBinding` untouched — no data migration.
    This is the storage-read boundary (`pages.feeds` jsonb); the inbound API path keeps
    an explicit-kind contract, which is why the default lives here and not on the type.
    """
    if isinstance(raw, dict) and not raw.get("kind"):
        raw = {**raw, "kind": "rss"}
    return _FEED_BINDING_ADAPTER.validate_python(raw)


# --- Module feed discovery (FEEDS-03d, ADR-0033 §5) --------------------------
# What an installed module DECLARES it can feed. Built at scaffold time from each
# module's module.json `feeds` array into the generated MODULE_FEED_SOURCES block
# (core/integrations/module_feeds.py) — deterministic, no runtime probing. The
# editor's "From a module" picker reads GET /api/feeds/module-sources → [] when no
# installed module declares feeds (honest-empty; the option has nothing to offer).


class ModuleFeedRef(BaseModel):
    """One feed an installed module declares — the ref the author binds to + its label."""

    model_config = ConfigDict(extra="forbid")

    ref: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_FEED_REF_REGEX,
        description="Stable feed id within the module → ModuleFeedBinding.feed_ref.",
    )
    label: str = Field(..., min_length=1, max_length=120, description="Human label for the picker.")
    description: str = Field(
        default="", max_length=280, description="One-line description of what the feed contains."
    )
    ordering: Literal["recent", "page_order"] = Field(
        default="recent", description="Item order: 'recent' newest first; 'page_order' the tree's."
    )


class ModuleFeedScope(BaseModel):
    """One narrowing a module feed offers — the second selector's options.

    Resolved at RUNTIME from live data, unlike `ModuleFeedRef` which is declared at build
    time in module.json. That difference is the whole reason this is a separate model: which
    regions and services exist depends on who has been added to the instance, so it cannot
    be a manifest entry.
    """

    model_config = ConfigDict(extra="forbid")

    value: str = Field(
        ...,
        min_length=1,
        max_length=96,
        pattern=MODULE_FEED_SCOPE_REGEX,
        description="The opaque token stored on the binding, e.g. 'region:FL'.",
    )
    label: str = Field(
        ..., min_length=1, max_length=120, description="Human label, e.g. 'Florida'."
    )
    group: str = Field(
        default="",
        max_length=60,
        description=(
            "Optional heading the selector groups under, e.g. 'Location' / 'Service'. A "
            "provider directory offers two KINDS of narrowing and a flat list of state "
            "codes mixed with service names reads as noise."
        ),
    )


class ModuleFeedSource(BaseModel):
    """An installed module + the feeds it declares — one entry in /api/feeds/module-sources."""

    model_config = ConfigDict(extra="forbid")

    module_key: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_KEY_REGEX,
        description="Installed module key.",
    )
    module_label: str = Field(
        ...,
        min_length=1,
        max_length=120,
        description="Human label for the module (module.json title).",
    )
    feeds: list[ModuleFeedRef] = Field(
        default_factory=list, description="The feeds this module declares (≥1 to appear at all)."
    )


# --- Reviews record + import result (FEEDS-03b) ------------------------------


#: The provenance an approved on-site review carries on its record (BACKLOG-0185). ONE
#: spelling: the schema declares it, `core.reviews` writes it, the dataset read and the
#: delete both key on it. A per-record `source` overrides the envelope's (`StaticFeedMeta`).
ReviewSource = Literal["on-site"]
ON_SITE_SOURCE: ReviewSource = "on-site"


class ReviewItem(BaseModel):
    """One canonical review record — the normalize target for a reviews import.

    (John, 2026-07-11.) Six fields. REQUIRED: author_name, rating, text. OPTIONAL:
    published_at, source_url, image_url. Maps to schema.org `Review` at render (03c):
    author_name→author.name, rating→reviewRating.ratingValue (bestRating 5),
    text→reviewBody, published_at→datePublished (only when present). The card render:
      • image_url present → the author image; absent → one/two initials from
        author_name in a circle.
      • source_url present → a 'Source' click-out link (label always 'Source');
        absent → nothing.

    URL fields are stored as-is (bounded) and made safe at RENDER via the shared
    `safe_href` allow-list (03c) — feed VALUES are untrusted; the import keeps the
    data, the render makes it safe.
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(
        # GENERATED HERE, at last (ECOM-REV-02, 2026-09-18). The field always promised
        # "auto-generated if absent" and nothing ever generated it, so every imported record
        # was id-less and only an on-site record (given the submission's uuid at approval)
        # could be found by identity. A record validated without an id now gets one and keeps
        # it through every later validation; migration 0050 stamps the records already stored.
        default_factory=lambda: str(uuid.uuid4()),
        max_length=64,
        description="Stable identity — the Reviews tab's delete finds a record by it.",
    )
    author_name: str = Field(..., min_length=1, max_length=200)
    rating: int = Field(
        ..., ge=1, le=5, description="1..5 → reviewRating.ratingValue (bestRating 5)."
    )
    text: str = Field(..., min_length=1, description="Review body; bounded by MAX_REVIEW_TEXT.")
    published_at: datetime = Field(
        ...,
        description="ISO → datePublished. REQUIRED — a row with no date is defaulted to the "
        "upload time at import (John, 2026-07-11), so nothing is skipped for a missing date.",
    )
    source_url: str | None = Field(
        default=None,
        max_length=2048,
        description="Optional click-out link to the source; renders a 'Source' link.",
    )
    image_url: str | None = Field(
        default=None,
        max_length=2048,
        description="Optional author image; the card falls back to initials when absent.",
    )
    # DECLARED, not extra (BACKLOG-0185). `append_to_feed` has written `source: "on-site"` on
    # every approved record since ECOM-REV-01, and `extra="forbid"` above meant the very
    # record the approval path writes could not be validated back: the dataset delete
    # 500'd on every on-site record, and the workbench listing skipped them on a tag it
    # could only read raw. The import path strips it — a JSON row cannot claim to be on-site.
    source: ReviewSource | None = Field(
        default=None,
        description="Provenance of an approved on-site review; absent on an imported record.",
    )

    @model_validator(mode="after")
    def _bound_text(self) -> ReviewItem:
        # MAX_REVIEW_TEXT is a runtime knob (one source of truth). Over-length text is
        # a per-ROW failure at import (the row is skipped-with-reason), not a fatal error.
        from core.config import get_settings

        cap = get_settings().MAX_REVIEW_TEXT
        if len(self.text) > cap:
            raise ValueError(f"review text exceeds {cap} characters (MAX_REVIEW_TEXT)")
        return self


class SkippedRow(BaseModel):
    """One source row rejected during a partial-accept import, with an honest reason."""

    row: int = Field(..., description="1-based source row/index (never swallowed — DOD-5).")
    reason: str = Field(..., description="Specific, honest reason (e.g. 'rating not in 1..5').")


class FeedImportResult(BaseModel):
    """What POST /api/feeds/import returns — normalize + partial-accept, no persistence.

    The endpoint parses → normalizes → returns accepted records + the skipped rows
    (with reasons); the editor then saves the binding through the existing page-update
    path (one write path — PQ-4). `status` is honest: `error` is a FATAL parse (nothing
    usable); `empty` is a clean parse with zero rows; `ok` is at least one accepted row.
    """

    status: Literal["ok", "empty", "error"] = Field(
        ..., description="ok/empty/error (fatal parse)."
    )
    feed_type: Literal["reviews", "custom"] = Field(...)
    meta: StaticFeedMeta | None = Field(
        default=None, description="Parsed envelope (reviews/JSON); null for flat CSV."
    )
    records: list[dict[str, object]] = Field(
        default_factory=list, description="Normalized, ACCEPTED records."
    )
    accepted: int = Field(default=0, description="Count of accepted records.")
    skipped: list[SkippedRow] = Field(
        default_factory=list, description="Bad rows, skipped-with-reason."
    )
    fields: list[str] = Field(
        default_factory=list, description="Discovered/declared templatable field names."
    )


# ── ECOM-REV-01 — a visitor's review, pending until a human approves it ─────────────────
#
# The bounds are the contract Nathan's form carries (`maxlength=600`, the 10-char floor,
# five radios) and Orly reads: every field is length- and range-bounded here, so the
# public write can never store more than a few hundred bytes of untrusted text per row.

REVIEW_SUBMISSION_NAME_MAX = 80
REVIEW_SUBMISSION_TEXT_MIN = 10
REVIEW_SUBMISSION_TEXT_MAX = 600
REVIEW_DECISION_NOTE_MAX = 200
#: The per-visitor-per-page cap: at most this many submissions from one `ip_hash` on one
#: page inside the window. Counted from the table, not from the in-memory limiter — the
#: limiter is the existing per-IP clamp on the ROUTE; this is the slower, durable second wall.
REVIEW_SUBMISSION_PER_PAGE_CAP = 3
REVIEW_SUBMISSION_WINDOW_HOURS = 12

SubmissionStatus = Literal["pending", "approved", "rejected"]


class ReviewSubmissionIn(BaseModel):
    """What the "Add your review" form posts (JSON from the panel, form-encoded with JS off).

    `website` is the honeypot: a human never sees the field, a form-filler fills it. A
    filled one is accepted silently (204 / the same redirect) and stored nowhere — refusing
    it would tell the bot which field gave it away.
    """

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    page_id: uuid.UUID = Field(..., description="The page the review is OF.")
    feed_name: str = Field(
        ...,
        min_length=1,
        max_length=40,
        pattern=SLUG_REGEX,
        description="The reviews feed the page places (the one carrying #reviews).",
    )
    author_name: str = Field(
        ...,
        min_length=1,
        max_length=REVIEW_SUBMISSION_NAME_MAX,
        description="Published as typed on approval (John, 2026-09-17).",
    )
    rating: int = Field(..., ge=1, le=5)
    text: str = Field(
        ...,
        min_length=REVIEW_SUBMISSION_TEXT_MIN,
        max_length=REVIEW_SUBMISSION_TEXT_MAX,
        description="A star with no words is not a review a shopper reads.",
    )
    website: str = Field(default="", max_length=2048, description="Honeypot — must be empty.")


class ReviewSubmissionOut(BaseModel):
    """202 — accepted and waiting for a human. Not 201: nothing public was created."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["pending"] = "pending"


class ReviewSubmissionRead(BaseModel):
    """One submission as the workbench lists it — the text in full, and the decision."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: uuid.UUID
    feed_name: str
    page_id: uuid.UUID
    author_name: str
    rating: int
    text: str
    submitted_at: datetime
    status: SubmissionStatus
    decided_at: datetime | None = None
    decided_by: str | None = None
    decision_note: str | None = None
    verified: bool = False


class ReviewSubmissionList(BaseModel):
    """The editor's list, newest first, plus the per-feed pending counts the Feeds tab
    shows as **Pending (n)** on each reviews feed's row — one call for both."""

    model_config = ConfigDict(extra="forbid")

    items: list[ReviewSubmissionRead]
    pending_by_feed: dict[str, int] = Field(
        default_factory=dict, description="feed_name → count of pending submissions."
    )


class ReviewRow(BaseModel):
    """One row of a page's review DATASET (ECOM-REV-02) — the union the Reviews tab lists.

    Two kinds, one shape. `on-site`: a `feed_review_submissions` row in any state (its
    `status` is the decision state). `imported`: a record the feed carried before anyone
    submitted anything — live by definition, so its `status` is the word "imported" rather
    than a decision. The Feeds tab keeps showing what a feed is CONFIGURED to carry; this
    is what a product's reviews ARE, in one list, newest first."""

    model_config = ConfigDict(extra="forbid")

    id: str
    kind: Literal["on-site", "imported"]
    feed_name: str
    author_name: str
    rating: int
    text: str
    at: datetime = Field(description="Submitted (on-site) or published (imported).")
    status: Literal["pending", "approved", "rejected", "imported"]
    # BACKLOG-0185 — an on-site record whose submission row is GONE (the table did not travel
    # through a rebuild, 0182) is listed from the feed side: public, counted, and until this
    # flag existed, unlisted. Its status is `approved` (it is in the feed) and its decision
    # is unknown; the tab labels it `no submission` and its delete takes the record path.
    submission_missing: bool = False
    decided_at: datetime | None = None
    decided_by: str | None = None
    decision_note: str | None = None
    source_url: str | None = None
    image_url: str | None = None


class ReviewDatasetOut(BaseModel):
    """The page's dataset, newest first, bounded — a product with 500 reviews is a problem
    the list should make visible, not page through (the submissions list's own rule)."""

    model_config = ConfigDict(extra="forbid")

    items: list[ReviewRow]


class ReviewDecisionOut(BaseModel):
    """The decided submission AND the feed binding as it now stands.

    The binding rides along because the Feeds editor holds the registry in a form that
    autosaves the WHOLE list: an approval that appended a record server-side would be
    overwritten by the editor's stale copy on its next save unless the editor re-seeds the
    row from what the server now holds. Returning it here is one write path (the decision)
    and one read of the truth, instead of the client re-deriving the record (PQ-4)."""

    model_config = ConfigDict(extra="forbid")

    submission: ReviewSubmissionRead
    feed: StaticFeedBinding


class ReviewDecisionIn(BaseModel):
    """Approve or reject one pending submission. A reject carries a one-line reason, kept."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    decision: Literal["approve", "reject"]
    note: str | None = Field(default=None, max_length=REVIEW_DECISION_NOTE_MAX)

    @model_validator(mode="after")
    def _reject_needs_a_reason(self) -> ReviewDecisionIn:
        if self.decision == "reject" and not self.note:
            raise ValueError("a reject carries a one-line reason")
        return self


class FeedItem(BaseModel):
    """One normalized feed item — the object the loop exposes per iteration.

    These field names ARE the public contract the author templates against
    (`{{title}}`, `{{link}}`, `{{pub_date}}`, `{{{description_html}}}`). Changing
    them is a breaking change to authored pages, so they are stable and documented.
    `description_html` is server-sanitized (bleach) so it is safe to emit raw
    (`{{{description_html}}}`); `description_text` is the tags-stripped form for
    `{{description_text}}`.
    """

    model_config = ConfigDict(from_attributes=True)

    title: str = Field(default="", description="Item title (plain text).")
    link: str = Field(default="", description="Canonical URL of the item.")
    guid: str = Field(default="", description="Stable unique id (falls back to link).")
    description_html: str = Field(
        default="", description="Summary HTML, bleach-sanitized — safe for {{{description_html}}}."
    )
    description_text: str = Field(default="", description="Summary as plain text (tags stripped).")
    pub_date: datetime | None = Field(
        default=None, description="Publication timestamp (parsed), or null if absent/unparseable."
    )
    image: str | None = Field(
        default=None, description="Lead image URL if the feed provides one, else null."
    )
    video: str | None = Field(
        default=None,
        description=(
            "Video URL if the item's media is a video (e.g. a video/* media:content or "
            "enclosure), else null. Rendered as a poster (`image`) + play badge that links "
            "OUT to `link` — never embedded inline (no third-party media-src) — so the "
            "presence of `video` is the signal to render a video card (D-14)."
        ),
    )


# The per-item fields a composer templates against, in display order. Mirrors FeedItem;
# `kind` tells the editor how to insert/preview each token (FEEDS-02b live discovery).
FEED_ITEM_FIELDS: tuple[tuple[str, str, Literal["text", "html", "url", "date", "image"]], ...] = (
    ("title", "Title", "text"),
    ("link", "Link", "url"),
    ("pub_date", "Date", "date"),
    ("pub_date_text", "Date (readable)", "date"),
    ("description_html", "Description (HTML)", "html"),
    ("description_text", "Description (text)", "text"),
    ("image", "Image", "image"),
    ("video", "Video", "url"),
    ("guid", "GUID", "text"),
)

# The RSS fields as the FeedData.fields contract (name + kind), derived from FEED_ITEM_FIELDS. The
# one `html` field (description_html) is the single raw render path; all others are escaped (§6).
RSS_FEED_FIELDS: tuple[FeedField, ...] = tuple(
    FeedField(name=name, kind=kind) for name, _label, kind in FEED_ITEM_FIELDS
)


# Honest-status states for the feed data envelope (PQ-5). Never 200-with-fake-data.
#   ok    — fetched fresh, items present.
#   empty — fetched successfully, zero items (e.g. "no upcoming events").
#   stale — upstream failed, last-good cached items served (marked so the page can note it).
#   error — upstream failed and no cache exists; items is empty, the page shows an honest state.
FeedStatus = Literal["ok", "empty", "stale", "error"]


class FeedData(BaseModel):
    """Envelope returned by the feed data endpoint and handed to the loop expander.

    `items` are open field-maps (FEEDS-03, ADR-0033 §6): the record is the honest
    unit and templates render by field NAME, so a plain dict is the natural shape.
    RSS still populates the well-known `FEED_ITEM_FIELDS` keys (a dumped FeedItem),
    so authored RSS loops are unchanged; a `static`/`reviews` feed carries whatever
    keys its records declare. `fields` names those keys + their kind (the render +
    composer contract); `aggregate` is present only for a typed feed that declares one.
    """

    name: str = Field(..., description="The binding name this data is for.")
    status: FeedStatus = Field(..., description="Honest fetch status (PQ-5).")
    items: list[dict[str, object]] = Field(
        default_factory=list, description="Normalized records as open field-maps (≤ count)."
    )
    fetched_at: datetime | None = Field(
        default=None, description="When the served items were fetched (null on cold error/static)."
    )
    fields: list[FeedField] = Field(
        default_factory=list,
        description="Templatable fields + kind — the render/composer contract (drives escaping).",
    )
    aggregate: RatingSummary | None = Field(
        default=None,
        description="Typed feeds (reviews) → schema.org AggregateRating; null for rss/custom.",
    )


class TagFeedSummary(BaseModel):
    """One core tag and how many items its outbound feed (`/rss/tag/{slug}`) carries.

    BACKLOG-0236: the AEO artifacts list a tag's feed only when it has items. They used to ask
    `/api/feeds/tag/{slug}` once per tag, all at once, which is what took the pool down. This is
    the same number in one read.
    """

    slug: str = Field(..., description="The core tag's slug.")
    name: str = Field(..., description="The core tag's display name.")
    item_count: int = Field(
        ...,
        ge=0,
        description=(
            "Items `GET /api/feeds/tag/{slug}` would return right now: every module's items in "
            "the tag, capped at the feed's own item limit. 0 means the feed is honestly empty."
        ),
    )


class ModuleFeedInspectRequest(BaseModel):
    """Admin compose-time request: which MODULE feed to sample, before it is saved.

    The sibling of `FeedInspectRequest`, and deliberately a separate model rather than a
    url-or-module union: `/inspect` runs the SSRF-guarded outbound fetch path and every word
    of its contract is about that. A module feed reaches no network at all — it calls an
    in-process provider — so sharing the request shape would put a no-network call behind a
    guard built for the network, and the next reader would have to work out which half applied.
    """

    model_config = ConfigDict(extra="forbid")

    module_key: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_KEY_REGEX,
        description="Installed module that declares the feed.",
        examples=["providers"],
    )
    feed_ref: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=MODULE_FEED_REF_REGEX,
        description="One of the module's declared feed refs.",
        examples=["all"],
    )
    scope: str | None = Field(
        default=None,
        max_length=96,
        pattern=MODULE_FEED_SCOPE_REGEX,
        description=(
            "Optional scope to sample, matching the binding's. The composer previews the "
            "feed the page will actually render — a sample from the unscoped feed would "
            "show the author items their scoped feed excludes."
        ),
    )


class FeedInspectRequest(BaseModel):
    """Admin compose-time request: a URL to inspect BEFORE it is saved as a binding."""

    model_config = ConfigDict(extra="forbid")

    url: str = Field(
        ...,
        min_length=1,
        max_length=2048,
        description="Feed URL to inspect. https only; the resolve-time SSRF guard runs at fetch.",
    )

    @field_validator("url")
    @classmethod
    def _https_only(cls, v: str) -> str:
        return check_feed_url_shape(v)


class FeedInspectField(BaseModel):
    """One templatable item field, with whether THIS feed populates it + a sample value."""

    name: str = Field(..., description="The token name, e.g. 'title' → {{title}}.")
    label: str = Field(..., description="Human label for the composer chip.")
    kind: Literal["text", "html", "url", "date", "image"] = Field(
        ..., description="How the editor inserts/previews this token."
    )
    populated: bool = Field(..., description="True if the fetched feed provides this field.")
    example: str = Field(default="", description="A short real sample value (truncated).")


class FeedInspectResult(BaseModel):
    """What POST /api/feeds/inspect returns — live discovery for the per-feed composer."""

    status: FeedStatus = Field(..., description="Honest fetch status (ok/empty/error).")
    fields: list[FeedInspectField] = Field(
        default_factory=list, description="Templatable item fields + per-feed availability."
    )
    sample: FeedItem | None = Field(
        default=None, description="One real fetched item for the live preview, or null."
    )
    item_count: int = Field(default=0, description="How many items the fetch returned.")
    fetched_at: datetime | None = Field(
        default=None, description="When the inspect fetch ran (null on error)."
    )
    sample_record: dict[str, str] | None = Field(
        default=None,
        description=(
            "One real sample as an OPEN field-map — the module/static shape. `sample` above "
            "is the fixed RSS FeedItem and cannot represent a record whose keys the module "
            "chose (`regions`, `services`, `tags`). Exactly one of the two is set."
        ),
    )
