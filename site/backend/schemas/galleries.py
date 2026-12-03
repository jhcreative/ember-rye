"""Pydantic schemas for page gallery bindings (GALLERY-01 / ADR-0021).

A *gallery binding* is the configuration the author builds in the editor: a name
to reference in the page HTML as `{{gallery.NAME}}`, an optional human title, and
an ordered list of items. Bindings live in `pages.galleries` (a jsonb list),
exactly like `pages.feeds` — validated here at the API edge, opaque jsonb at the
DB layer (same trust posture as the html/js/scss buffers).

The deliberate contrast with a feed binding (ADR-0021 Decision 4): a feed's
*content* is third-party, fetched at render — which is why feeds carry an SSRF
guard, a fetch/cache layer, and a status envelope. A gallery's content is
**first-party and self-contained**: the binding *is* the content (item metadata
plus a reference to a first-party `media` row). So there is no outbound fetch and
no SSRF surface here. The only untrusted-at-render dimension is that author text
(`alt`/`caption`/`keywords`/`credit`) and `href` surface on a PUBLIC page — so
those are bounded and shape-validated here, and the render-time expander
HTML-escapes every value (the `{{field}}` discipline from feed-template.ts). This
schema is the edge; the escaping is the render-time backstop. Defense in depth.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.href import safe_href
from core.pages import SLUG_REGEX
from core.registry_dates import RegistryRow

# Display mode for a gallery (GALLERY-01 / ADR-0021 addendum + Jony's interaction
# map). "slide" and "grid" render the SAME semantic markup; `layout` only picks the
# CSS/JS presentation. "slide" is the default (a horizontal scroll-snap track);
# "grid" is the thumbnail wall whose items open a full-screen zoom.
#
# "logos" (GALLERY-03, John 2026-08-17) is a THIRD, deliberately narrower mode: a
# read-only logo-wall carousel (client/partner marks, "as seen in"-type row), not a
# photo gallery wearing different CSS. It reuses the slide layout's slider rail
# (it reads as a strip, not a wall) but renders a stripped-down item — image + alt
# only, no caption overlay, no href wrap, no credit line, no lightbox — because a
# logo mark is a fact ("this company exists"), not editorial content. `lightbox`
# below is ignored for a "logos" binding; the renderer never wires zoom for it,
# whatever the stored value.
GalleryLayout = Literal["slide", "grid", "logos"]

# The box every image in a slide or grid gallery is cropped to (BACKLOG-0499). 4:3 is the
# default and today's look, so a binding stored before 0499 renders exactly as it did. The
# other three exist because a subject has a shape: jewelry is photographed tall (4:5), a
# product on white is square (1:1), a film still is wide (16:9). The renderer asks the
# server for that crop (`ar=4x5`, routers/media.CROP_ASPECTS), never a CSS-only trim of a
# 4:3 file. A logo strip has no box (fixed height, width auto), so it ignores this.
GalleryAspect = Literal["4:3", "4:5", "1:1", "16:9"]

# Bound the per-page gallery surface. "Mostly one per page" (John, ADR-0021) — a
# page with more than a handful of distinct galleries is a smell, and an unbounded
# list bloats the page's token budget (PQ-1) and render cost (PQ-3). Lower than the
# feed cap by design: multiple galleries on one page is the rare case.
MAX_GALLERIES_PER_PAGE = 4

# Bound the items in a single gallery. The first use case (event recaps) is ~10–15
# photos; this leaves headroom without letting one gallery fan a page's DOM/JSON-LD
# out without limit (PQ-1 / PQ-3). A cap exists by design; it is tunable.
MAX_ITEMS_PER_GALLERY = 60

# Per-keyword and per-field length bounds. Keywords are surfaced terms, not prose —
# a long "keyword" is a smell (and Madi's anti-stuffing veto lives in content review,
# not here; this just bounds shape).
MAX_KEYWORDS_PER_ITEM = 12


class GalleryItem(BaseModel):
    """One image in a gallery — the PRD §7 content model. Stored in a binding's
    `items` (jsonb).

    `media_id` references the shared media library (ADR-0009/0016) — the bytes are
    NOT duplicated here; the binding holds only the editorial metadata plus the
    pointer. `alt` (image CONTENT, for AT/SEO) must be distinct from `caption` (the
    editorial OVERLAY text) — that distinction is the whole AEO play (PRD AC-2), and
    it is enforced below at the edge so an editor save with the two identical 422s
    rather than shipping a redundant signal.
    """

    model_config = ConfigDict(extra="forbid")

    media_id: str = Field(
        ...,
        min_length=1,
        max_length=64,
        description="UUID of the media-library row whose bytes this item displays.",
        examples=["7b6f1c2e-0a1b-4c3d-8e5f-9a0b1c2d3e4f"],
    )
    alt: str = Field(
        ...,
        min_length=1,
        max_length=300,
        description=(
            "Describes the image's CONTENT for assistive tech and SEO. Specific, not "
            "decorative. MUST be distinct from `caption` (PRD AC-2)."
        ),
        examples=["Heather Reilly Hiemstra speaking on a sourcing panel at a 2025 expo"],
    )
    caption: str | None = Field(
        default=None,
        max_length=500,
        description=(
            "Editorial OVERLAY text, rendered as real DOM text (the 'magic' — PRD AC-1). "
            "Null/empty = a plain accessible image, still valid."
        ),
        examples=["At the Cannadelic Global Summit booth"],
    )
    keywords: list[str] | None = Field(
        default=None,
        max_length=MAX_KEYWORDS_PER_ITEM,
        description=(
            "Searchable terms surfaced in the DOM and fed to JSON-LD (PRD AC-9). Every "
            "term must be true of the photo — no stuffing (content review owns that)."
        ),
        examples=[["Cannadelic Global Summit", "sexual wellness", "Sarasota"]],
    )
    href: str | None = Field(
        default=None,
        max_length=2048,
        description=(
            "Optional link target (product page / CTA). https:// or a site-relative path "
            "(starting with '/' or '#') only — javascript:/data:/http: are rejected at the edge."
        ),
        examples=["/products/intimacy-oil"],
    )
    credit: str | None = Field(
        default=None,
        max_length=200,
        description="Optional attribution line.",
        examples=["Photo: SRQ Magazine"],
    )

    @field_validator("keywords")
    @classmethod
    def _strip_blank_keywords(cls, v: list[str] | None) -> list[str] | None:
        # An array carrying "" asserts a blank term — drop blanks so the DOM/JSON-LD
        # never surface an empty keyword (honest content, PQ-5). Empty result → null.
        if v is None:
            return None
        cleaned = [k.strip() for k in v if k and k.strip()]
        return cleaned or None

    @field_validator("href")
    @classmethod
    def _safe_href(cls, v: str | None) -> str | None:
        # The href lands in an <a> on a PUBLIC page. The rule (allow only absolute
        # https, site-relative paths, and fragments; reject javascript:/data:/http:/
        # protocol-relative) is the ONE source of truth in core.href, shared verbatim
        # with schemas/blocks.py (DRY — ADR-0023 §7). This schema is the edge; the
        # render-time expander HTML-escapes every value as the second line of defense.
        return safe_href(v)

    @model_validator(mode="after")
    def _alt_distinct_from_caption(self) -> GalleryItem:
        # PRD AC-2: alt (content) and caption (editorial) do two different jobs; if
        # they are byte-identical the gallery emits a redundant signal and the alt is
        # decorative. Fail fast at the edge so the editor surfaces it on save.
        caption = (self.caption or "").strip()
        if caption and self.alt.strip() == caption:
            raise ValueError(
                "alt must be distinct from caption (PRD AC-2) — "
                "describe the image, don't repeat the overlay"
            )
        return self


class GalleryBinding(RegistryRow):
    """One configured gallery on a page. Stored in `pages.galleries` (jsonb).

    `name` is the slug the author references as `{{gallery.NAME}}`; slug-shaped so it
    is safe to interpolate into the template-region marker and reads naturally
    (`event-recap`, `booth`). `items` is ordered — display + JSON-LD honor that order.
    An empty `items` list is allowed (the editor creates a gallery, then fills it).
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        ...,
        min_length=1,
        max_length=40,
        pattern=SLUG_REGEX,
        description="Identifier referenced in the page HTML as {{gallery.NAME}}.",
        examples=["event-recap"],
    )
    title: str | None = Field(
        default=None,
        max_length=120,
        description=(
            "Optional human title — shown above the gallery and used as the "
            "ImageGallery JSON-LD `name`."
        ),
        examples=["Cannadelic Global Summit 2025"],
    )
    layout: GalleryLayout = Field(
        default="slide",
        description=(
            "Display mode. 'slide' (default) = a horizontal scroll-snap track; "
            "'grid' = a thumbnail wall. Both render identical semantic markup; this "
            "only selects the presentation. Lightbox zoom is a SEPARATE toggle "
            "(`lightbox`) that applies to either mode."
        ),
        examples=["slide"],
    )
    lightbox: bool = Field(
        default=True,
        description=(
            "When true, clicking an image opens a full-screen zoom (works in BOTH "
            "slide and grid). When false, images are static — and the hover effect "
            "is suppressed too, since there is nothing to open."
        ),
        examples=[True],
    )
    # Nullable rather than defaulted to "4:3": a binding stored before 0499 has no key, and
    # reading it back as null keeps every existing client's shape (the same reading
    # `pages.card_aspect` takes). Null and "4:3" render identically.
    aspect: GalleryAspect | None = Field(
        default=None,
        description=(
            "The crop every image in a slide or grid gallery takes: '4:3', '4:5', '1:1' or "
            "'16:9'; null reads as '4:3', the look before BACKLOG-0499. Served as a real "
            "server-side crop. Ignored by 'logos'."
        ),
        examples=["4:5"],
    )
    items: list[GalleryItem] = Field(
        default_factory=list,
        max_length=MAX_ITEMS_PER_GALLERY,
        description="Ordered gallery items. Display and JSON-LD honor this order.",
    )
