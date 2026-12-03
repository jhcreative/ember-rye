"""Pydantic schemas for /api/pages*.

These are the OpenAPI contract Nathan codes the frontend against. RTS-2:
schemas defined before route bodies. Per AC-CMS01.10, this file exposes
six schemas:

  - PageBase       — fields shared by Create/Update inputs.
  - PageCreate     — POST /api/pages body. Slug + title required;
                     html/js/scss optional with default ''.
  - PageUpdate     — PUT /api/pages/{slug} body. All four fields required;
                     slug + is_home are NOT in the input shape (immutable).
  - PageRead       — full page record returned by GET /api/pages/{slug}
                     and the create/update endpoints.
  - PageListItem   — slim record returned by GET /api/pages (no body
                     fields). Keeps the menu-fetch payload tight per
                     AC-CMS01.03 / BP-3.
  - PageOrderUpdate — PUT /api/pages/order body, a list of slugs.

Validation rules that live in `core/pages.py` (slug shape regex and the
reserved-slug list) are imported here so the schema applies them at the
edge — invalid input never reaches the router. Per Fowler's DRY: one
source of truth for both rules; this file consumes it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.pages import RESERVED_SLUGS, SLUG_REGEX, is_valid_slug
from schemas.blocks import MAX_BLOCKS_PER_PAGE, ContentMode, PageBlock, PageBlockStack
from schemas.feed_writes import FeedBinding, WrittenFeedBindings
from schemas.galleries import MAX_GALLERIES_PER_PAGE, GalleryBinding
from schemas.hero import HeroText
from schemas.page_errors import PageErrorResponse as PageErrorResponse
from schemas.page_errors import PageVersioned
from schemas.page_parent import CardAspectField, PageReadExtras
from schemas.site_settings import MediaDimensions
from schemas.structured_data import StructuredData
from schemas.tags import TagBrief

# Publication state. Two values to start (ADR-0010 follow-up): a page is `draft`
# until an admin publishes it. A visibility flag over a single content copy — not
# a draft/published snapshot pair (editing a published page goes live immediately).
# The DB CHECK constraint (migration 0006) is the storage backstop.
PageStatus = Literal["draft", "published"]

# Page template choice (EDITOR-2P Phase-1). The *rendering template* the operator
# picks for a page — fully independent of the parent/child hierarchy (`parent_id`).
# A top-level page may use the 'child' template and a child may use 'pillar'; the
# value carries no coupling to the nav structure. New/unset pages default to
# 'child'. The DB CHECK constraint (migration 0013) is the storage backstop.
PageLayout = Literal["pillar", "child"]

# Nav placement (FOOTERNAV) — WHICH menu a top-level page belongs to. Additive to
# the pillar/child machinery: the "Parent" select offers 'Pillar' + each pillar
# (unchanged); this value lets it ALSO offer 'Footer' and 'Private'.
#   - 'header'  = a header pillar (the default; every pre-existing page).
#   - 'footer'  = listed in the FOOTER nav, excluded from the header (privacy/about).
#   - 'private' = published-capable but in no navigation (a deliberate escape hatch).
# Only meaningful for top-level pages; a child renders under its header parent and
# its nav_area is inert. The DB CHECK `nav_area IN (...)` (migration 0025) backstops.
PageNavArea = Literal["header", "footer", "private"]

# Page mode (ADR-0029) — the fourth, orthogonal discriminator. 'navigation' (the
# default, every existing page) renders the page's own content; 'module' mounts an
# installed module named by `module_key`. Independent of content_mode and layout.
# The DB CHECK `page_mode IN ('navigation','module')` + the null-coupling CHECK
# (module_key non-null iff module) are the storage backstops (core migration 0022).
PageMode = Literal["navigation", "module"]

# Hero composition (HERO-01 / HERO-02) — the page's presentation template, independent
# of the pillar/child `layout`:
#   - 'image_hero'  = full-bleed hero image that settles into the header on scroll.
#   - 'text_hero'   = the SAME full-viewport arrival and settle, composed from authored
#                     copy instead of the page title (HERO-02): five optional slots in
#                     `hero_text`, with an OPTIONAL background image reusing
#                     hero_media_id. No longer a stub.
#   - 'text_banner' = the text_hero COMPOSITION without the arrival (BACKLOG-0148): the
#                     same five slots + optional ground, rendered in flow as the page's
#                     opening band under the site header. No settle, no dock, no cue.
#   - 'simple_text' = a normal page with the canonical title and no hero (the default).
# New/unset pages default to 'simple_text'. The DB CHECK constraint (migration 0016)
# is the storage backstop; it has admitted all three values since day one.
HeroLayout = Literal["image_hero", "text_hero", "text_banner", "simple_text"]

# Media-id shape (ALBUM-01, Orly M-2). A media-library reference is a canonical
# 36-char hyphenated UUID — exactly what gen_random_uuid() emits and what the serve
# path parses (`uuid.UUID(stem[-36:])`, routers/media.py). Constraining the WRITE
# schemas to this shape is a SECURITY control, not cosmetics: hero_media_id /
# thumbnail_media_id are interpolated into the frontend hero/card image URL, and the
# hero path today writes that URL UNENCODED into an inline-style CSS `url("…")`
# (ImageHero.tsx). An unconstrained string could carry a `");background:url(…` CSS
# break-out — stored CSS injection reachable by any author-tier writer. A value that
# must match this pattern CANNOT escape a url()/src sink, so the field is safe by
# CONSTRUCTION regardless of how a (built or future) renderer consumes it. Applied to
# the write models only; the read model echoes already-stored values verbatim.
MEDIA_ID_REGEX = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"

# ---- Base / shared --------------------------------------------------------


class PageBase(BaseModel):
    """Fields shared by PageCreate and PageUpdate inputs.

    `title` is the only field common to both: PageCreate carries `slug`
    additionally and PageUpdate omits slug (immutable per AC-CMS01.06).
    Body fields html/js/scss differ in optionality per shape.
    """

    title: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Human-readable page title. Rendered as menu label and <title>.",
        examples=["About"],
    )
    # page_mode / module_key (ADR-0029) — shared by create and update so the
    # coupling is validated in ONE place (PQ-4). Both optional on the wire: on
    # create, omitting page_mode applies the 'navigation' default (DB
    # server_default); on update, None means "unchanged".
    page_mode: PageMode | None = Field(
        default=None,
        description=(
            "Page mode (ADR-0029): 'navigation' (default — the page renders its own "
            "content) or 'module' (the page mounts the installed module named by "
            "module_key). Independent of content_mode/layout. Omit on create for the "
            "'navigation' default; omit on update to leave unchanged. Invalid value → 422."
        ),
        examples=["navigation"],
    )
    module_key: str | None = Field(
        default=None,
        max_length=64,
        description=(
            "The installed module this page mounts, when page_mode='module' (e.g. "
            "'providers'). Must be null when page_mode='navigation'. Validated to name a "
            "module actually installed in this instance by the router (unknown → 422)."
        ),
        examples=["providers"],
    )

    nav_area: PageNavArea | None = Field(
        default=None,
        description=(
            "Which menu a TOP-LEVEL page belongs to (FOOTERNAV): 'header' (a header "
            "pillar — the default), 'footer' (a footer nav link, excluded from the "
            "header), or 'private' (published-capable but in no navigation). Omit on "
            "create for the 'header' default; omit on update to leave unchanged. Inert "
            "for a child page (parent_slug set) — it renders under its header parent. "
            "Invalid value → 422."
        ),
        examples=["footer"],
    )

    published_at: datetime | None = Field(
        default=None,
        description=(
            "First-class publish timestamp (BLOG-06). Set by the server on the first "
            "draft→published transition and never re-dated by later edits. **Editor-settable** "
            "for backdating (imports, re-runs; the Workbench's Published field sends the day at "
            "12:00 UTC): an explicit value overrides the auto-set; an explicit null clears it. "
            "A date after today (the calendar day at UTC+14) is refused, 422 "
            "PUBLISHED_AT_IN_FUTURE (BACKLOG-0454); it is not a schedule. Omit to leave the "
            "stored value unchanged. Auth-gated, so anonymous callers cannot set it. Feeds/index/"
            "RSS order by this column (fallback created_at, never updated_at)."
        ),
        examples=["2024-03-01T09:00:00Z"],
    )

    @model_validator(mode="after")
    def _page_mode_module_key_coupling(self) -> PageBase:
        """Enforce page_mode ⟺ module_key at the API edge (friendly 422 before DB).

        The rule (ADR-0029, mirrored by the DB CHECK in core migration 0022):
          - page_mode == 'module'      → module_key MUST be present.
          - page_mode == 'navigation'  → module_key MUST be absent.
          - page_mode is None (update: unchanged) → skip; the router reconciles
            against the stored mode and the DB CHECK is the backstop. We do NOT
            reject a lone module_key here because on update it may accompany an
            already-'module' stored page; the DB CHECK catches a true violation.

        Router-level check (not here): that module_key names an INSTALLED module —
        the schema cannot know this instance's vendored-module set.
        """
        if self.page_mode == "module" and not self.module_key:
            raise ValueError("page_mode='module' requires module_key")
        if self.page_mode == "navigation" and self.module_key is not None:
            raise ValueError("page_mode='navigation' forbids module_key")
        return self


class PageCreate(PageBase):
    """POST /api/pages body — see AC-CMS01.05.

    `slug` validation runs at this layer so 422 fires before any DB hit:
      - shape rule: matches `^[a-z0-9][a-z0-9-]*$` (core/pages.SLUG_REGEX).
      - reserved rule: not in core/pages.RESERVED_SLUGS.

    The duplicate-slug check is enforced at the database layer (UNIQUE
    constraint on `pages.slug`) and surfaced by the router as 422
    VALIDATION_ERROR — that's correct because uniqueness is a stateful
    rule that depends on what's currently in the table.

    `is_home` is deliberately not in this schema. Per AC-CMS01.05, even if
    a client sent it, the router ignores it and writes is_home=false. The
    schema simply doesn't accept the field — extra inputs are rejected via
    `model_config = {"extra": "forbid"}` on the route side if we wanted that
    behavior, but here we follow Pydantic's default (ignore extras) since
    the AC says "ignore is_home in body" not "reject."
    """

    slug: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=SLUG_REGEX,
        description=(
            "URL slug. Lowercase alphanumerics and hyphens only; cannot start with a "
            "hyphen. Reserved slugs (home, editor, ops, api, login, logout, assets, "
            "static) are rejected. See core/pages.py for the full reserved list and the "
            "rationale for each."
        ),
        examples=["about"],
    )
    html: str = Field(
        default="",
        description=(
            "Raw HTML body, rendered unsanitized per ADR-0005. **Requires the editor "
            "role or above** (SEC-01) — presenting a non-empty value as `author` is "
            "403 CONTENT_PRIVILEGE. Note that EVERY page is created in Blocks mode "
            "(content_mode='blocks'), regardless of this buffer: a page becomes "
            "Code-mode only via a later PUT that sets content_mode='code'. So this "
            "buffer is stored but not yet authoritative at create time."
        ),
        examples=["<section><h1>About</h1></section>"],
    )
    js: str = Field(
        default="",
        description=(
            "Raw JS, IIFE-wrapped at render time per ADR-0005. **Requires the agency "
            "role** (SEC-01) — the renderer hands this buffer the page's CSP nonce, so "
            "the CSP is no defense against its contents. Non-empty from any lower role "
            "is 403 CONTENT_PRIVILEGE."
        ),
        examples=[""],
    )
    scss: str = Field(
        default="",
        description=(
            "Raw SCSS, compiled and scope-prefixed at render time per ADR-0005. "
            "**Requires the editor role or above** (SEC-01); non-empty as `author` is "
            "403 CONTENT_PRIVILEGE."
        ),
        examples=[""],
    )

    parent_slug: str | None = Field(
        default=None,
        description=(
            "Slug of the top-level parent page. Omit (or null) to create a top-level "
            "page. If set, the named page must exist and itself be top-level (the "
            "one-level rule, UPM-01) — otherwise 422. A child's slug need only be "
            "unique among its siblings, not globally."
        ),
        examples=["services"],
    )
    under_module_pillar: bool = Field(
        default=False,
        description=(
            "Module-admin opt-in (ADR-0047 §1). A `page_mode='module'` pillar is NOT an "
            "allowed parent for a generic create: a plain content page must not be made a "
            "child of a module pillar (that would be a headless, item-less 'product'/'post' "
            "in the global page tree). Set this ONLY from a module console's `+Product`/"
            "`+Post` create-and-navigate flow, which then fills the module's own extension. "
            "Left false (the default, and what the generic `+Page` flow sends), a module "
            "pillar named as `parent_slug` is refused 422 MODULE_PILLAR_PARENT — the "
            "belt-and-braces backstop behind the picker's UI exclusion. Generic: the rule "
            "keys on the parent's `page_mode`, never a module name."
        ),
        examples=[False],
    )
    tag_slugs: list[str] | None = Field(
        default=None,
        description=(
            "Tags to attach (UPM-02), as a full desired set. Each slug must name an "
            "existing tag (unknown → 422). Omit for no tags. Set-reconciliation: the "
            "array is the complete set, not a delta."
        ),
        examples=[["web-design", "featured"]],
    )
    feeds: WrittenFeedBindings = Field(
        default_factory=list,
        description=(
            "RSS/feed bindings on this page (Plan 1). Each is referenced in the HTML "
            "loop as {{#feed.NAME}}. Omit for no feeds. The full desired set, not a delta."
        ),
        examples=[[{"name": "news", "kind": "rss", "url": "https://example.com/rss", "count": 5}]],
    )
    galleries: list[GalleryBinding] = Field(
        default_factory=list,
        max_length=MAX_GALLERIES_PER_PAGE,
        description=(
            "Photo-gallery bindings on this page (GALLERY-01). Each is referenced in the "
            "HTML as {{gallery.NAME}} (or auto-appended if no placeholder is present). Omit "
            "for none. The full desired set, not a delta."
        ),
        examples=[[{"name": "event-recap", "title": "Summit 2025", "items": []}]],
    )
    layout: PageLayout | None = Field(
        default=None,
        description=(
            "Template choice for the page (EDITOR-2P): 'pillar' or 'child'. The rendering "
            "template only — fully independent of the parent/child hierarchy (a top-level "
            "page may use 'child', a child may use 'pillar'). **Optional on the wire** — "
            "omit it and the server applies the default 'child' (the DB server_default). "
            "Sending an invalid value (anything but 'pillar'/'child') is rejected with 422."
        ),
        examples=["child"],
    )
    hero_layout: HeroLayout | None = Field(
        default=None,
        description=(
            "Hero composition (HERO-01): 'image_hero' (full-bleed image settling into the "
            "header), 'text_hero', 'text_banner' (the text_hero composition in flow, no "
            "arrival — BACKLOG-0148), or 'simple_text' (normal page). Optional — omit and the "
            "server applies the default 'simple_text'. Invalid values → 422."
        ),
        examples=["image_hero"],
    )
    hero_media_id: str | None = Field(
        default=None,
        pattern=MEDIA_ID_REGEX,
        description=(
            "Media-library UUID of the hero image — used only when hero_layout='image_hero'. "
            "Null/omit otherwise. UUID-shaped (MEDIA_ID_REGEX) — a non-UUID is rejected 422."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    hero_focal_x: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Hero image focal point X (0..1 fraction, D-08) for the 4:5 mobile crop. "
            "Null/omit auto-centres. Meaningful only with hero_layout='image_hero'."
        ),
        examples=[0.5],
    )
    hero_focal_y: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Hero image focal point Y (0..1 fraction, D-08). Null/omit auto-centres.",
        examples=[0.5],
    )
    hero_text: HeroText | None = Field(
        default=None,
        description=(
            "Hero Text composition (HERO-02) — five optional slots (eyebrow, headline, body, "
            "cta, code), used only when hero_layout='text_hero'. Null/omit for no hero copy. "
            "May be incomplete at save; the PUBLISH gate requires at least one filled slot. "
            "A text_hero page's optional BACKGROUND image reuses hero_media_id above."
        ),
    )
    structured_data: StructuredData | None = Field(
        default=None,
        description=(
            "The page's own schema.org entity (BACKLOG-0149) — `Person` today, emitted as "
            "JSON-LD beside WebPage. Null/omit for none."
        ),
    )
    thumbnail_media_id: str | None = Field(
        default=None,
        pattern=MEDIA_ID_REGEX,
        description=(
            "Media-library UUID of the page's card thumbnail (ALBUM-01) — its cover image in a "
            "pillar's child card grid. Independent of the hero and of any gallery. Null/omit for "
            "no thumbnail (the card grid then falls back to hero → first gallery image → …). "
            "UUID-shaped (MEDIA_ID_REGEX) — a non-UUID is rejected 422."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    thumbnail_focal_x: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Thumbnail focal point X (0..1 fraction, ALBUM-01) for the 4:5 card crop. Its own "
            "focal point, independent of the hero's. Null/omit auto-centres."
        ),
        examples=[0.5],
    )
    thumbnail_focal_y: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Thumbnail focal point Y (0..1 fraction, ALBUM-01). Null/omit auto-centres.",
        examples=[0.5],
    )
    search_phrase: str | None = Field(
        default=None,
        # BOUNDED (Orly, BP-6 Low, 2026-07-28). Free text with no cap, on a field any writer
        # can set. It was API-only until BLOG-WB surfaced it in the Post editor, so it is now
        # reachable through the UI and deserves the same discipline `meta_description` has
        # (320). A target PHRASE is a handful of words; 120 is already generous, and the cap
        # bounds the column rather than trusting the client to be reasonable.
        max_length=120,
        description=(
            "Primary AEO target phrase for the page. Stored verbatim; no scoring. Omit or "
            "null for no target phrase."
        ),
        examples=["small business web design"],
    )
    meta_description: str | None = Field(
        default=None,
        max_length=320,
        description=(
            "The page's meta description — rendered into the public head as "
            '<meta name="description"> and the schema.org `description` (Madi\'s AEO '
            "surface). A free-form sentence; distinct from search_phrase (the keyword). "
            "~155–160 chars is the SEO/AEO sweet spot (engines truncate there); capped at "
            "320 to bound abuse while leaving slack. Omit or null for none."
        ),
        examples=[
            "Bespoke small-business websites, hand-built and fast — design, build, and "
            "care from a tiny studio."
        ],
    )
    og_title: str | None = Field(
        default=None,
        max_length=70,
        description=(
            "BACKLOG-0226 — the page's share title: rendered as og:title and twitter:title "
            "when set, otherwise the page title is used. <title> and the nav label never read "
            "it, so a short nav label ('About') can carry a descriptive share title. Capped at "
            "70 (share cards truncate around there). Blank is stored as null."
        ),
        examples=["About Heather Reilly Hiemstra and Rockstar Blends"],
    )
    subtitle: str | None = Field(
        default=None,
        max_length=400,
        description=(
            "The page's on-page subtitle — one or two sentences rendered as an <h2> "
            "directly beneath the <h1>, in the content column. Distinct from "
            "meta_description, which is the SEO/AEO sentence and already doubles as the "
            "child-card summary; this one is written for a reader who is already on the "
            "page. Capped at 400 (two sentences with slack). Null for none."
        ),
        examples=[
            "Heavyweight cotton, screen-printed six miles up the road. The flame sits "
            "small on the left chest \u2014 the same mark that is on the door."
        ],
    )

    @field_validator("slug")
    @classmethod
    def _slug_not_reserved(cls, v: str) -> str:
        """Reject reserved slugs at the validation layer.

        Pydantic's `pattern=SLUG_REGEX` handles the shape rule; this
        validator runs after `pattern` and adds the reserved-list check.
        Both checks return the same 422 response code, but the operator-
        visible error message names which rule was violated — useful when
        debugging "why was my slug rejected?".

        It applies to EVERY slug, a child's included (BACKLOG-0292): a page's
        editor is `/workbench/<slug>` whatever its parent, so a child slugged
        `content` would be as uneditable as a top-level page.
        """
        if v in RESERVED_SLUGS:
            raise ValueError(
                f"slug '{v}' is reserved by the framework — see core/pages.RESERVED_SLUGS"
            )
        return v


class PageUpdate(PageBase, PageVersioned, CardAspectField):
    """PUT /api/pages/{slug} body — see AC-CMS01.06.

    All four fields (title + body buffers) are required. `slug` is in the
    URL, not the body, and is immutable AT THIS VERB — a routine content save
    has no business relocating a page's address, and doing so through a body
    field would apply silently, with none of the redirect-cascade machinery a
    real rename needs. `is_home` is also immutable, unconditionally (no verb
    changes it). Per AC-CMS01.06, "if either is in body, ignored silently OR
    422 — your call": we choose **silent ignore** to keep the surface lenient
    (clients that do a round-trip GET → modify → PUT will pass through extra
    fields, and 422'ing on those would be hostile to that idiom). The OpenAPI
    doc and this docstring make the immutability contract explicit.

    RENAME-01: a page's slug IS editable, deliberately through its own verb —
    `POST /api/pages/{slug}/rename` (and the child equivalent) — which writes
    the automatic 301 cascade a slug change demands. See that route (and
    `PageRenameRequest`) rather than expecting `PUT` to grow a `slug` field.

    Pydantic's default `extra` behavior (ignore) gives us the silent-ignore semantics for free:
    `slug`/`is_home` are not in the schema. `base_updated_at` is `PageVersioned`'s (0456).
    """

    byline: str | None = Field(
        default=None,
        max_length=120,
        description=(
            "The name a READER sees on this page — the visible byline and `BlogPosting.author` "
            "(BACKLOG-0209). A display name, never an email. Omit to leave it unchanged; an "
            "explicit null or blank clears it (the byline then resolves: the owner's own name "
            "for a client-side author/editor, else the site's `default_byline`, else the "
            "Organization — never the agency/admin operator's name). **Changing it requires the "
            "editor role or above** — an `author` that sends a DIFFERENT value is 403; sending "
            "the stored value back (a GET→PUT round trip) is accepted."
        ),
        examples=["Heather Reilly Hiemstra"],
    )

    html: str = Field(
        ...,
        description=(
            "Raw HTML body. Required; pass an empty string to clear. **Requires the "
            "editor role or above** (SEC-01) — a non-empty value from an `author` is "
            "403 CONTENT_PRIVILEGE. Blocks-mode saves send `\"\"` (the buffer is the "
            "system render cache there, not source)."
        ),
        examples=["<section><h1>About</h1></section>"],
    )
    js: str = Field(
        ...,
        description=(
            "Raw JS. Required; pass an empty string to clear. **Requires the agency "
            "role** (SEC-01) — this buffer is handed the page's CSP nonce at render, so "
            "no downstream control constrains it. Non-empty from editor/admin/author is "
            "403 CONTENT_PRIVILEGE."
        ),
        examples=[""],
    )
    scss: str = Field(
        ...,
        description=(
            "Raw SCSS. Required; pass an empty string to clear. **Requires the editor "
            "role or above** (SEC-01); non-empty as `author` is 403 CONTENT_PRIVILEGE."
        ),
        examples=[""],
    )
    parent_slug: str | None = Field(
        default=None,
        description=(
            "Reparent the page (UPM-01). **Only applied if present in the request body** — "
            "the router checks `model_fields_set`, so omitting it leaves the parent unchanged, "
            "while an explicit `null` promotes the page to top-level. A non-null value moves it "
            "under that (top-level) parent. The one-level rule is enforced; violations → 422."
        ),
        examples=["services"],
    )
    tag_slugs: list[str] | None = Field(
        default=None,
        description=(
            "Reconcile the page's tags to this exact set (UPM-02). **Only applied if present "
            "in the request body** (`model_fields_set`) — omit to leave tags unchanged; pass "
            "`[]` to clear all. Each slug must name an existing tag (unknown → 422)."
        ),
        examples=[["web-design"]],
    )
    status: PageStatus | None = Field(
        default=None,
        description=(
            "Change the publication state. **Only applied if present in the request "
            "body** — a plain Save omits it, leaving the status unchanged (editing a "
            "live page stays live; editing a draft stays draft). Send 'published' to "
            "publish, 'draft' to unpublish. The home page cannot be set to 'draft' "
            "(a draft home = no site root) — the router 422s that."
        ),
        examples=["published"],
    )
    feeds: WrittenFeedBindings | None = Field(
        default=None,
        description=(
            "Reconcile the page's feed bindings to this exact set (Plan 1). **Only applied "
            "if present in the request body** (`model_fields_set`) — omit to leave feeds "
            "unchanged; pass `[]` to clear all."
        ),
        examples=[[{"name": "news", "kind": "rss", "url": "https://example.com/rss", "count": 5}]],
    )
    galleries: list[GalleryBinding] | None = Field(
        default=None,
        max_length=MAX_GALLERIES_PER_PAGE,
        description=(
            "Reconcile the page's gallery bindings to this exact set (GALLERY-01). **Only "
            "applied if present in the request body** (`model_fields_set`) — omit to leave "
            "galleries unchanged; pass `[]` to clear all."
        ),
        examples=[[{"name": "event-recap", "title": "Summit 2025", "items": []}]],
    )
    content_mode: ContentMode | None = Field(
        default=None,
        description=(
            "Switch the authoritative content surface (BLOCKS-01 / ADR-0023): 'code' = the "
            "html/js/scss buffers, 'blocks' = the ordered blocks[]. **Only applied if present "
            "in the request body** (`model_fields_set`) — omit to leave the mode unchanged. "
            "The router enforces Code↔Blocks exclusivity at the edge (AC-7): in Blocks mode "
            "`html` is treated as compiled-output, not source; switching Code→Blocks on a "
            "populated page starts `blocks` empty and retains `html` as a recoverable artifact."
        ),
        examples=["blocks"],
    )
    blocks: PageBlockStack | None = Field(
        default=None,
        max_length=MAX_BLOCKS_PER_PAGE,
        description=(
            "Reconcile the page's Blocks-mode stack to this exact list (BLOCKS-01). **Only "
            "applied if present in the request body** (`model_fields_set`) — omit to leave the "
            "stack unchanged; pass `[]` to clear it. Rejected (422) unless the page is (or is "
            "being switched to) Blocks mode (AC-7). On the publish transition, a Section "
            "lacking ≥1 h2 or ≥1 non-empty p is rejected 422, naming the offending index (AC-8)."
        ),
        examples=[[{"type": "section", "nodes": []}]],
    )
    layout: PageLayout | None = Field(
        default=None,
        description=(
            "Template choice for the page (EDITOR-2P): 'pillar' or 'child'. The rendering "
            "template only — fully independent of the parent/child hierarchy. **Only applied "
            "if present in the request body** (`model_fields_set`) — omit to leave the "
            "layout unchanged. Sending an invalid value (anything but 'pillar'/'child') "
            "is rejected with 422."
        ),
        examples=["child"],
    )
    hero_layout: HeroLayout | None = Field(
        default=None,
        description=(
            "Hero composition (HERO-01): 'image_hero' | 'text_hero' | 'text_banner' | "
            "'simple_text'. **Only "
            "applied if present in the request body** (`model_fields_set`) — omit to leave it "
            "unchanged. Invalid values → 422."
        ),
        examples=["image_hero"],
    )
    hero_media_id: str | None = Field(
        default=None,
        pattern=MEDIA_ID_REGEX,
        description=(
            "Media-library UUID of the hero image (image_hero only). **Only applied if present "
            "in the request body** — omit to leave unchanged; pass null to clear. UUID-shaped "
            "(MEDIA_ID_REGEX) — a non-UUID is rejected 422."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    hero_focal_x: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Hero focal point X (0..1 fraction, D-08) for the 4:5 mobile crop. **Only applied "
            "if present** — omit to leave unchanged; pass null to revert to auto-centre."
        ),
        examples=[0.5],
    )
    hero_focal_y: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Hero focal point Y (0..1 fraction, D-08). **Only applied if present** — omit to "
            "leave unchanged; pass null to revert to auto-centre."
        ),
        examples=[0.5],
    )
    hero_text: HeroText | None = Field(
        default=None,
        description=(
            "Hero Text composition (HERO-02) — five optional slots (eyebrow, headline, body, "
            "cta, code). **Only applied if present in the request body** — omit to leave "
            "unchanged; pass null to clear. Switching hero_layout away from 'text_hero' does "
            "NOT clear it, so switching back reuses the copy (PP-8)."
        ),
    )
    structured_data: StructuredData | None = Field(
        default=None,
        description=(
            "The page's own schema.org entity (BACKLOG-0149). **Only applied if present in "
            "the request body** — omit to leave unchanged; pass null to clear."
        ),
    )
    thumbnail_media_id: str | None = Field(
        default=None,
        pattern=MEDIA_ID_REGEX,
        description=(
            "Media-library UUID of the page's card thumbnail (ALBUM-01). **Only applied if "
            "present in the request body** — omit to leave unchanged; pass null to clear. "
            "UUID-shaped (MEDIA_ID_REGEX) — a non-UUID is rejected 422."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    thumbnail_focal_x: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Thumbnail focal point X (0..1 fraction, ALBUM-01) for the 4:5 card crop. **Only "
            "applied if present** — omit to leave unchanged; pass null to revert to auto-centre."
        ),
        examples=[0.5],
    )
    thumbnail_focal_y: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description=(
            "Thumbnail focal point Y (0..1 fraction, ALBUM-01). **Only applied if present** — "
            "omit to leave unchanged; pass null to revert to auto-centre."
        ),
        examples=[0.5],
    )
    search_phrase: str | None = Field(
        default=None,
        # BOUNDED (Orly, BP-6 Low, 2026-07-28). Free text with no cap, on a field any writer
        # can set. It was API-only until BLOG-WB surfaced it in the Post editor, so it is now
        # reachable through the UI and deserves the same discipline `meta_description` has
        # (320). A target PHRASE is a handful of words; 120 is already generous, and the cap
        # bounds the column rather than trusting the client to be reasonable.
        max_length=120,
        description=(
            "Primary AEO target phrase for the page. Stored verbatim; no scoring. Null for "
            "no target phrase."
        ),
        examples=["small business web design"],
    )
    meta_description: str | None = Field(
        default=None,
        max_length=320,
        description=(
            "The page's meta description (rendered as <meta name=\"description\"> + "
            "schema.org `description`). Free-form; distinct from search_phrase. ~155–160 "
            "chars is the SEO/AEO sweet spot; capped at 320. Null for no description."
        ),
        examples=[
            "Bespoke small-business websites, hand-built and fast — design, build, and "
            "care from a tiny studio."
        ],
    )
    og_title: str | None = Field(
        default=None,
        max_length=70,
        description=(
            "BACKLOG-0226 — the page's share title: rendered as og:title and twitter:title "
            "when set, otherwise the page title is used. <title> and the nav label never read "
            "it, so a short nav label ('About') can carry a descriptive share title. Capped at "
            "70 (share cards truncate around there). Blank is stored as null."
        ),
        examples=["About Heather Reilly Hiemstra and Rockstar Blends"],
    )
    subtitle: str | None = Field(
        default=None,
        max_length=400,
        description=(
            "The page's on-page subtitle — one or two sentences rendered as an <h2> "
            "directly beneath the <h1>, in the content column. Distinct from "
            "meta_description, which is the SEO/AEO sentence and already doubles as the "
            "child-card summary; this one is written for a reader who is already on the "
            "page. Capped at 400 (two sentences with slack). Null for none."
        ),
        examples=[
            "Heavyweight cotton, screen-printed six miles up the road. The flame sits "
            "small on the left chest \u2014 the same mark that is on the door."
        ],
    )


# ---- Output shapes --------------------------------------------------------


class PublicAuthorName(BaseModel):
    """The email-free public author-name projection (BLOG-07, Orly B-5).

    WHAT THIS EXPOSES: the authoring operator's DISPLAY NAME parts only — the
    nullable `first_name`/`last_name` off their `User` row. Nothing else.

    WHY EMAIL IS EXCLUDED — BY CONSTRUCTION, not by a runtime filter: `Page.author`
    stores the operator's LOGIN EMAIL (see routers/pages.py header). This shape has
    NO email field, so an email cannot be assigned into it, and the resolver that
    builds it (`_author_display_name_of`) SELECTs only `first_name`/`last_name` —
    the email is used only as a WHERE-clause lookup key, never read into the output.
    A future edit cannot accidentally leak the email through this projection without
    adding a field here, which a reviewer would see.

    WHAT THIS DEFENDS AGAINST: publishing a real person's login email to the open
    web — into the rendered byline, the `BlogPosting.author` JSON-LD, and any RSS a
    module emits from it. The frontend `byline.displayName` joins these parts into a
    human name and falls back to the site/Organization name when both are blank, so a
    missing name degrades to the honest publisher name, never an id and never an email.
    """

    model_config = ConfigDict(from_attributes=True)

    first_name: str | None = Field(
        default=None,
        description="The author's given name, or null when unset. NEVER an email.",
        examples=["Dana"],
    )
    last_name: str | None = Field(
        default=None,
        description="The author's family name, or null when unset. NEVER an email.",
        examples=["Okafor"],
    )


class PageListItem(BaseModel):
    """Slim record returned by GET /api/pages — see AC-CMS01.03.

    Body fields (html/js/scss) are deliberately omitted. The list endpoint
    is consumed by the menu-fetch and the editor-list view; both surfaces
    only need the metadata. Full body loads per-page via GET /{slug}.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID = Field(..., description="Page UUID.")
    slug: str = Field(..., description="URL slug.")
    title: str = Field(..., description="Human-readable title.")
    parent_slug: str | None = Field(
        default=None,
        description=(
            "Slug of this page's top-level parent, or null if this page is itself "
            "top-level. Lets the editor/nav compose the tree without a second fetch. "
            "Resolved from `parent_id` by the router (the ORM stores the id)."
        ),
    )
    sort_order: int = Field(
        ...,
        description=(
            "Manual ordering position within the sibling group (top-level, or under "
            "a parent). Home is implicit-first."
        ),
    )
    is_home: bool = Field(..., description="True for the (single) home row.")
    page_mode: PageMode = Field(
        default="navigation",
        description=(
            "Page mode (ADR-0029): 'navigation' or 'module'. Carried in the slim list so "
            "the nav/resolver can tell a module-mount page from a content page without a "
            "second fetch."
        ),
        examples=["navigation"],
    )
    module_key: str | None = Field(
        default=None,
        description=(
            "The installed module a 'module'-mode page mounts (e.g. 'providers'); null for "
            "'navigation' pages."
        ),
        examples=["providers"],
    )
    status: PageStatus = Field(
        ...,
        description=(
            "Publication state. 'draft' pages are hidden from the public read "
            "endpoints (an authenticated admin sees them); 'published' pages are "
            "live. Carried in the slim list so the editor can badge each row."
        ),
        examples=["published"],
    )
    nav_area: PageNavArea = Field(
        default="header",
        description=(
            "Which menu a top-level page belongs to (FOOTERNAV): 'header' (pillar), "
            "'footer', or 'private'. Carried in the slim list so the header nav can "
            "filter to pillars, the footer nav can select its own set, and the editor "
            "can show a placement column — all without a second fetch."
        ),
        examples=["footer"],
    )
    thumbnail_media_id: str | None = Field(
        default=None,
        description=(
            "Media-library UUID of the page's card thumbnail (ALBUM-01) — its cover image "
            "when the page appears in a pillar's child card grid (the album index). Rides in "
            "the slim list so the card grid renders each child's cover WITHOUT a second fetch "
            "(same pattern as page_mode/nav_area); null when no thumbnail is set."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    thumbnail_focal_x: float | None = Field(
        default=None,
        description=(
            "Thumbnail focal point X (0..1 fraction, ALBUM-01) for the 4:5 card crop; "
            "null = auto-centre."
        ),
        examples=[0.5],
    )
    thumbnail_focal_y: float | None = Field(
        default=None,
        description="Thumbnail focal point Y (0..1 fraction, ALBUM-01); null = auto-centre.",
        examples=[0.5],
    )
    meta_description: str | None = Field(
        default=None,
        description=(
            "The page's authored one-sentence description. Rides the slim list so a pillar's "
            "child card can carry a SUMMARY under its title — the card grid is the pillar's "
            "secondary navigation, and a destination is easier to choose with a sentence than "
            "with a title alone. Reuses the existing SEO/AEO description rather than adding a "
            "second 'summary' the client would have to write twice and keep in step. Null when "
            "the author has not written one; the card falls back to a generic prompt."
        ),
        examples=["How Ember & Rye became a wood-fired supper club with live jazz."],
    )
    card_media_id: str | None = Field(
        default=None,
        description=(
            "The page's EFFECTIVE card cover (ALBUM-02) — what a pillar's card grid actually "
            "renders. Resolved server-side by falling back: authored thumbnail → hero → first "
            "gallery image → first image block → null. Distinct from thumbnail_media_id (the "
            "authored value): a child with no thumbnail still gets a cover here. Always "
            "UUID-shaped or null — a non-UUID media_id authored into a gallery/block is skipped "
            "(the resolver guards it). Populated on a page's own read (`GET /{slug}`) and "
            "for a pillar's children (`GET /{pillar}` → children[]); on the flat page list only "
            "with `?covers=true` (the Workbench list, ADR-0105), else null."
        ),
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    card_focal_x: float | None = Field(
        default=None,
        description=(
            "Effective card cover focal point X (0..1, ALBUM-02); set only when the "
            "resolved cover is the thumbnail or hero (galleries/blocks auto-centre); "
            "null = auto-centre."
        ),
        examples=[0.5],
    )
    card_focal_y: float | None = Field(
        default=None,
        description="Effective card cover focal point Y (0..1, ALBUM-02); null = auto-centre.",
        examples=[0.5],
    )
    created_at: datetime = Field(..., description="ISO-8601 timestamp.")
    updated_at: datetime = Field(..., description="ISO-8601 timestamp.")


class PageRead(PageListItem, PageReadExtras):
    """Full record returned by GET /api/pages/{slug} and create/update — see AC-CMS01.04.

    Inherits the metadata fields from PageListItem and adds the three body
    buffers. Same `from_attributes=True` config so the route can do
    `PageRead.model_validate(page_orm_obj)`. Share words + parent key: `PageReadExtras`.
    """

    model_config = ConfigDict(from_attributes=True)

    html: str = Field(..., description="Raw HTML body.")
    js: str = Field(..., description="Raw JS.")
    scss: str = Field(..., description="Raw SCSS.")
    # SEC-04 — the raw-email `author` / `last_edited_by` fields are DELIBERATELY ABSENT
    # from this response model. They previously carried the operator's LOGIN EMAIL and
    # were returned by `_to_read` on the ANONYMOUS public `GET /api/pages/{slug}`, so
    # every generated instance leaked its author's email to the open web (the
    # johnhiemstra.com dogfood would have published `create@johnhiemstra.com`).
    #
    # John's ruling: a display NAME is the author identity in EVERY author context; the
    # email is ONLY the server-side ownership key (`Page.author`, the DB column, drives
    # the ADR-0027 `author`-tier "own pages only" check in `require_page_owner`). That
    # comparison is `claims.sub == Page.author`, done entirely server-side — it never
    # needs the email in a response. Removing the fields here (rather than nulling them
    # at the edge) makes the leak impossible BY CONSTRUCTION: there is no field on the
    # wire for the email to travel through, so no future handler edit can re-leak it
    # without a reviewer seeing a field re-added. Ownership is unaffected (AC-04.03);
    # this is purely the byline/PII surface. The two projections below are what author
    # identity is presented through everywhere instead.
    byline: str | None = Field(
        default=None,
        description=(
            "The page's deliberately-set byline (BACKLOG-0209) — a display name, or null when "
            "none is set. The editor shows and edits it; what a reader sees is always "
            "`author_display_name`, which already applies it."
        ),
    )
    author_display_name: PublicAuthorName | None = Field(
        default=None,
        description=(
            "The reader's byline as email-free name parts (BLOG-07 / SEC-04; BACKLOG-0209), the "
            "ONLY author identity this API exposes: the page's byline, else a client-side "
            "writer's own name, else the site's default byline. Never a login email (`Page.author`"
            " stays server-side). Null → the frontend falls back to the site/Organization name."
        ),
    )
    author_url: str | None = Field(
        default=None,
        description="BACKLOG-0582: path of the published page declaring the byline's Person.",
    )
    last_edited_by_display_name: PublicAuthorName | None = Field(
        default=None,
        description=(
            "The email-free display-name projection of the operator who last SAVED the page "
            "(SEC-04) — the same email-excluded shape as `author_display_name`, resolved from "
            "`Page.last_edited_by` (a login email held only as internal audit state). The "
            "editor's authorship-meta footer reads it. Null on a public read (0539: only the "
            "signed-in preview carries it), or when no named user saved the page, the row is "
            "gone, or no name is set. The raw `last_edited_by` email is never on the wire (SEC-04)."
        ),
    )
    published_at: datetime | None = Field(
        default=None,
        description=(
            "First-class publish timestamp (BLOG-06): set once on the first "
            "draft→published transition, editor-settable for backdating, and never "
            "re-dated by content edits. Null on drafts (never published) and on rows "
            "that pre-date the column and were not backfilled. Feeds/index/RSS order "
            "by this (fallback created_at, never updated_at)."
        ),
        examples=["2024-03-01T09:00:00Z"],
    )
    tags: list[TagBrief] = Field(
        default_factory=list,
        description="Tags attached to this page (UPM-02), by name. Empty if untagged.",
    )
    feeds: list[FeedBinding] = Field(
        default_factory=list,
        description="Feed bindings on this page (Plan 1). Empty if none configured.",
    )
    galleries: list[GalleryBinding] = Field(
        default_factory=list,
        description="Photo-gallery bindings on this page (GALLERY-01). Empty if none configured.",
    )
    content_mode: ContentMode = Field(
        default="code",
        description=(
            "Which content surface is authoritative (BLOCKS-01 / ADR-0023): 'code' = the "
            "html/js/scss buffers (today's behavior, every migrated page), 'blocks' = the "
            "ordered blocks[]. In Blocks mode `html` is the system-compiled render cache, not "
            "the source of truth. The frontend branches on this flag at the top of render."
        ),
        examples=["code"],
    )
    blocks: list[PageBlock] = Field(
        default_factory=list,
        description=(
            "Blocks-mode ordered typed stack (BLOCKS-01). Authoritative only when "
            "content_mode == 'blocks'; empty (and ignored) in Code mode."
        ),
    )
    layout: PageLayout = Field(
        default="child",
        description=(
            "Template choice for the page (EDITOR-2P): 'pillar' or 'child'. The rendering "
            "template only — fully independent of the parent/child hierarchy."
        ),
        examples=["child"],
    )
    hero_layout: HeroLayout = Field(
        default="simple_text",
        description=(
            "Hero composition (HERO-01): 'image_hero' | 'text_hero' | 'text_banner' | "
            "'simple_text'. The frontend branches on this to render the Image Hero, the "
            "Text Hero, the Text Banner (the same composition in flow, no arrival) or the "
            "standard page."
        ),
        examples=["image_hero"],
    )
    hero_media_id: str | None = Field(
        default=None,
        description="Media-library UUID of the hero image (image_hero only); null otherwise.",
        examples=["3cdd055a-1400-4574-91ba-38fcae0b1d5e"],
    )
    hero_focal_x: float | None = Field(
        default=None,
        description=(
            "Hero focal point X (0..1 fraction, D-08) for the 4:5 mobile crop; null = auto-centre."
        ),
        examples=[0.5],
    )
    hero_focal_y: float | None = Field(
        default=None,
        description="Hero focal point Y (0..1 fraction, D-08); null = auto-centre.",
        examples=[0.5],
    )
    hero_text: HeroText | None = Field(
        default=None,
        description=(
            "Hero Text composition (HERO-02) — five optional slots (eyebrow, headline, body, "
            "cta, code); null when no hero copy is authored. The frontend renders it only "
            "when hero_layout='text_hero', but it is returned whatever the layout, because "
            "switching layouts KEEPS the copy (PP-8)."
        ),
    )
    structured_data: StructuredData | None = Field(
        default=None,
        description=(
            "The page's own schema.org entity (BACKLOG-0149) — `Person` today; null when the "
            "page declares nothing beyond Tailor's WebPage."
        ),
    )
    # thumbnail_media_id / thumbnail_focal_* are inherited from PageListItem (ALBUM-01) —
    # they ride the slim list so a pillar's children carry their cover; PageRead gets them
    # for free via inheritance (unlike hero_*, which is detail-only and declared above).
    search_phrase: str | None = Field(
        default=None,
        description=(
            "Primary AEO target phrase for the page. Stored verbatim; no scoring. Null when "
            "no target phrase is set."
        ),
        examples=["small business web design"],
    )
    meta_description: str | None = Field(
        default=None,
        max_length=320,
        description=(
            "The page's meta description (rendered as <meta name=\"description\"> + "
            "schema.org `description`). Free-form; distinct from search_phrase. Null when "
            "no description is set."
        ),
        examples=[
            "Bespoke small-business websites, hand-built and fast — design, build, and "
            "care from a tiny studio."
        ],
    )
    og_title: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0226 — the page's share title (og:title + twitter:title); null means "
            "the page title is used."
        ),
        examples=["About Heather Reilly Hiemstra and Rockstar Blends"],
    )
    subtitle: str | None = Field(
        default=None,
        max_length=400,
        description=(
            "The page's on-page subtitle — one or two sentences rendered as an <h2> "
            "directly beneath the <h1>, in the content column. Distinct from "
            "meta_description, which is the SEO/AEO sentence and already doubles as the "
            "child-card summary; this one is written for a reader who is already on the "
            "page. Capped at 400 (two sentences with slack). Null for none."
        ),
        examples=[
            "Heavyweight cotton, screen-printed six miles up the road. The flame sits "
            "small on the left chest \u2014 the same mark that is on the door."
        ],
    )
    children: list[PageListItem] = Field(
        default_factory=list,
        description=(
            "Child pages, ordered by sort_order (UPM-01). Populated for a pillar "
            "(a top-level page that has children); empty for leaf and child pages. "
            "The public pillar render (UPM-03) lists these; the editor builds the tree."
        ),
    )
    # BACKLOG-0201 — the PageRead sidecar BACKLOG-0111 filed and deliberately deferred until
    # a production call site needed it. A "whole image" Image block is that call site: it
    # serves the uncropped rendition at the image's own aspect, so the renderer has no fixed
    # 900x600 to stamp — it needs each image's TRUE intrinsic pair or the browser reserves
    # the wrong box and the column reflows on decode. The site-settings sidecar covers only
    # the gallery registry's media, never a page's own blocks, hence this one.
    #
    # Scoped to the ids THIS payload already discloses (the page's contain-fit Image blocks'
    # `media_id`s — they are in `blocks` above), never the library: the same disclosure rule
    # as the site-settings sidecar (Orly). Derived at read time, so it cannot go stale when an
    # image is replaced. Only `contain` ids are looked up: a `cover` block renders the fixed
    # 3:2 crop and consumes nothing here, so asking for its size would be a query whose
    # answer is thrown away.
    #
    # BACKLOG-0111 (2026-09-22): a Section's floated figure is the second consumer — the last
    # public `<img>` producer that shipped unsized. Its id is in `blocks` too, so the
    # disclosure rule holds unchanged.
    media_dimensions: dict[str, MediaDimensions] = Field(
        default_factory=dict,
        description=(
            "Intrinsic dimensions for the media this page renders at its natural shape — "
            "fit='contain' Image blocks (BACKLOG-0201) and Section figures (BACKLOG-0111) — "
            "keyed by media id. Derived at read time. Ids whose dimensions are unknown are "
            "ABSENT, never zero — a consumer tests for presence and emits no width/height "
            "when missing."
        ),
    )


# ---- Rename (RENAME-01) ----------------------------------------------------


class PageRenameRequest(BaseModel):
    """POST /api/pages/{slug}/rename and .../{parent}/{child}/rename body.

    Slugs were immutable at PUT (`PageUpdate` deliberately excludes `slug` —
    it's in the URL, and a routine content save has no business relocating a
    page's address). A rename is a different, rarer act with a real side
    effect — every inbound link to the OLD address needs a 301 — so it gets
    its own verb rather than a body field PUT would apply silently. Same
    slug-shape + reserved-list rule `PageCreate.slug` enforces, mirrored here
    verbatim (not narrowed to top-level pages — `PageCreate`'s validator
    doesn't narrow either, despite its own docstring's claim that reserved
    rejection is top-level-only; kept consistent with actual create behavior
    rather than inventing a new asymmetry here).
    """

    new_slug: str = Field(
        ...,
        min_length=1,
        max_length=64,
        pattern=SLUG_REGEX,
        description=(
            "The page's new slug. Same validation PageCreate.slug applies "
            "(shape + reserved list); sibling-group uniqueness is checked at "
            "the router, same as create. Renaming to the page's own current "
            "slug is a 422 — there is nothing to redirect from."
        ),
        examples=["about-us"],
    )

    @field_validator("new_slug")
    @classmethod
    def _new_slug_not_reserved(cls, v: str) -> str:
        if v in RESERVED_SLUGS:
            raise ValueError(
                f"slug '{v}' is reserved by the framework — see core/pages.RESERVED_SLUGS"
            )
        return v


class PageRenameRedirect(BaseModel):
    """One old→new full-path 301 the rename wrote (RENAME-01 cascade)."""

    old_path: str = Field(
        ..., description="The page's full path before the rename.", examples=["/about"]
    )
    new_path: str = Field(
        ..., description="The page's full path after the rename.", examples=["/about-us"]
    )


class PageRenameResult(BaseModel):
    """POST .../rename response — the renamed page plus the honest redirect cascade.

    `redirects_created` lists every 301 the rename wrote, in order: the renamed
    page itself first, then each of its children (a pillar rename cascades —
    every child's full path changes with it), ordered by `sort_order`. Never
    empty — a successful rename always writes at least one redirect (for
    itself); if any entry in the cascade could not be honestly written (a
    genuine chain against an existing manual redirect rule), the WHOLE rename
    is rejected 409 REDIRECT_CONFLICT rather than landing partially (PQ-5).
    """

    page: PageRead
    redirects_created: list[PageRenameRedirect] = Field(
        ..., description="Every 301 the rename created, self first then children."
    )


# ---- Reorder --------------------------------------------------------------


class PageOrderUpdate(BaseModel):
    """PUT /api/pages/order body — AC-CMS01.08, parent-scoped per UPM-01.

    Reorder is now **scoped to a single sibling group** (UPM-01 / ADR-0010):
    because child slugs are no longer globally unique, a flat slug list is
    ambiguous. `parent_slug` names the group — null (or omitted) is the
    top-level group; a slug is that pillar's children. `order` lists the
    slugs of that group's members in the desired order.

    Validation of "every slug exists *in this group*, none is home, no
    duplicates" runs in the router because it depends on DB state.

    The schema enforces shape only:
      - `order` is a non-empty list of slug-shaped strings.
      - `parent_slug`, if present, is slug-shaped.
    """

    parent_slug: str | None = Field(
        default=None,
        description=(
            "The sibling group to reorder: null/omitted = the top-level group; a "
            "slug = that (top-level) pillar's children. Every entry in `order` must "
            "belong to this group, else 422."
        ),
        examples=["services"],
    )
    order: list[str] = Field(
        ...,
        min_length=1,
        description=(
            "Slugs of the named sibling group, in desired display order. Home is "
            "implicit-first and cannot appear here. See AC-CMS01.08 / UPM-01."
        ),
        examples=[["web-design", "branding", "seo"]],
    )

    @field_validator("order")
    @classmethod
    def _order_entries_match_slug_shape(cls, v: list[str]) -> list[str]:
        for slug in v:
            if not is_valid_slug(slug):
                raise ValueError(
                    f"slug '{slug}' in order list does not match {SLUG_REGEX}"
                )
        return v
