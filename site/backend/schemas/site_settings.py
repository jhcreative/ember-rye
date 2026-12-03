"""Pydantic schemas for /api/site-settings.

The Site tab edits a singleton config. The original Site/contact tab always sends
the FULL desired set (a field cleared in the UI arrives as null); the site-galleries
and site-feeds tabs each autosave a PARTIAL body containing only their own field.
The router resolves both with one contract: a field genuinely ABSENT from the wire
(`exclude_unset`) means "leave unchanged"; a field explicitly sent as `null` means
"clear it". So this is real PATCH semantics, not a full-replace — every caller,
partial or complete, gets the same unambiguous rule.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Literal
from zoneinfo import available_timezones

from pydantic import BaseModel, ConfigDict, Field, field_validator

from core.href import safe_href
from schemas.feed_writes import FeedProblem, WrittenFeedBindings
from schemas.feeds import FeedBinding
from schemas.galleries import GalleryBinding

# Site-level binding caps (BIND-01). Looser than the per-page caps (MAX_FEEDS_PER_PAGE=8,
# MAX_GALLERIES_PER_PAGE=4, schemas/feeds.py / schemas/galleries.py) on purpose: those bound
# how many bindings ONE page reasonably shows at once ("mostly one per page" — a smell past
# a handful). A site-level registry is shared across every page, so a site with a dozen pages
# each wanting one or two distinct feeds/galleries genuinely needs more total definitions than
# any single page ever would. Still a closed cap, not unbounded — tunable, same posture as
# the per-page ones.
MAX_SITE_FEEDS = 24
MAX_SITE_GALLERIES = 20

# BACKLOG-0270 — the <title> tail's cap. A search result shows roughly 60 characters of a
# title (about 580px of Arial); the suffix exists to leave the PAGE room in that width, so a
# suffix that could fill it alone defeats its own purpose. 60 is that ceiling, not a target —
# "Rockstar Blends" is 15.
TITLE_SUFFIX_MAX = 60

# Supported social platforms (FOOTERNAV) — the set the public footer ships a brand
# icon for. Constrained at the edge so a stored link can never name a platform we
# cannot render. The set widens WITHOUT a migration (the column is opaque jsonb):
# add a glyph component on the frontend + a value to this literal and the tuple.
SocialPlatform = Literal["facebook", "instagram", "linkedin", "youtube"]
_SUPPORTED_SOCIAL_PLATFORMS = ("facebook", "instagram", "linkedin", "youtube")

# BACKLOG-0522 (John, 2026-11-29: "1 cap 2"): a platform carries at most two profiles, the
# brand and the founder being the case 0191 was written for. A third is almost always a
# mistake, and it crowds the footer row.
MAX_LINKS_PER_PLATFORM = 2


class SocialLink(BaseModel):
    """One footer social link — a supported platform + its profile URL.

    `extra="forbid"` so an unknown key is a 422, not silently dropped (these are
    published, first-party display values). The URL is run through the SAME public
    href allow-list as gallery/inline links (core.href.safe_href), then further
    narrowed to an absolute `https://` — a social profile is always an off-site
    encrypted URL, never a site-relative path or fragment. Default-deny: a
    `javascript:`/`data:`/`http:`/protocol-relative value fails closed (Orly).
    """

    model_config = ConfigDict(extra="forbid")

    platform: SocialPlatform = Field(
        ...,
        description="Supported platform: 'facebook', 'instagram', 'linkedin', or 'youtube'.",
        examples=["instagram"],
    )
    url: str = Field(
        ...,
        description="The profile URL — must be an absolute https:// link.",
        examples=["https://instagram.com/yourbrand"],
    )
    # BACKLOG-0191 — the author's name for THIS profile, so a brand with two Instagram
    # accounts (Rockstar: the brand and the founder) gives each icon its own accessible name
    # and title. Optional when a platform appears once (the platform name serves); REQUIRED on
    # every row of a platform that appears more than once (the list validator below), so two
    # icons never share one name — the BACKLOG-0158 defect shape, refused at the source.
    label: str | None = Field(
        default=None,
        max_length=60,
        description="Optional accessible name for this profile ('@rockstarblends'); required "
        "when the same platform is linked more than once.",
        examples=["Heather on Instagram"],
    )

    @field_validator("label")
    @classmethod
    def _label_words(cls, v: str | None) -> str | None:
        cleaned = " ".join(v.split()) if v else ""
        return cleaned or None

    @field_validator("url")
    @classmethod
    def _https_url(cls, v: str) -> str:
        """Reject any URL that isn't a safe absolute https:// link (→ 422)."""
        safe = safe_href(v)
        if not safe or not safe.startswith("https://"):
            raise ValueError("social link url must be an absolute https:// URL")
        return safe


# GA4's actual measurement-ID shape (GA-01): a literal "G-" followed by 10 uppercase
# alphanumeric characters, e.g. "G-ABC1234DEF". Validated here, not just at the frontend
# (PQ-21's backend half — the backend stays the authority and re-validates verbatim).
GA_MEASUREMENT_ID_REGEX = re.compile(r"^G-[A-Z0-9]{10}$")

# Strict 6-hex colour shape. This is BOTH the data-quality gate AND the
# CSS-injection defence (Orly): brand colours are interpolated into an inline
# `:root{…}` <style> block at render, so anything but a literal `#RRGGBB` —
# `red`, `#12`, `navy; }`, an unbalanced brace — is a style-injection vector and
# must never reach the DB or the emitted CSS. Default-deny: only this shape passes.
_HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")

# BACKLOG-0101 — the wordmark's case and tracking. Both are printed into root.tsx's inline <style>
# on EVERY route, so the shape check here is the CSS-injection defence, like the brand hexes:
# a closed enum and a bounded number, never free text.
WordmarkCase = Literal["uppercase", "lowercase"]
WORDMARK_TRACKING_MIN = -0.05
WORDMARK_TRACKING_MAX = 0.30

# BACKLOG-0546 — the image hero's scrim. Both values are printed into root.tsx's inline <style>,
# so, like the wordmark, a closed enum and a bounded integer, never free text. 90 is the ceiling:
# a 100% scrim is not a photograph any more, it is a band.
HeroScrimShape = Literal["full", "gradient"]
HERO_SCRIM_STRENGTH_MIN = 0
HERO_SCRIM_STRENGTH_MAX = 90
# BACKLOG-0554 — a closed enum printed into the inline <style>: never CSS.
HeadingAlign = Literal["left"]
# BACKLOG-0577 — the link colour, a closed enum: unset is the accessible blue.
LinkColor = Literal["brand"]

# The four brand fields, in palette order. Shared by the validator and kept in
# lockstep with the model columns / SiteSettingsRead fields.
_BRAND_FIELDS = ("brand_primary", "brand_secondary", "brand_background", "brand_text")


class MediaDimensions(BaseModel):
    """One media item's intrinsic pixel size. Both axes known, or the entry is absent."""

    # gt=0 on both (Orly, F-3). The model comment on `media.width` declines a CHECK
    # constraint on the grounds that "the pair is enforced by the one writer" — there are
    # three: `probe_dimensions`, the portability importer (which coerces types without
    # range-checking), and direct SQL. A negative pair reached real public markup as
    # `width="-1" height="-2147483648"` before this bound existed.
    width: int = Field(..., gt=0, description="Intrinsic pixel width of the stored image.")
    height: int = Field(..., gt=0, description="Intrinsic pixel height of the stored image.")


MAX_FOOTER_TITLE = 120
MAX_FOOTER_COLUMNS = 4
MAX_FOOTER_PARAGRAPHS = 6
MAX_FOOTER_LINES = 6
MAX_FOOTER_PARAGRAPH_CHARS = 600


class FooterText(BaseModel):
    """FOOT-01 — the footer fine print. Plain text only: this is disclaimer copy, and a link
    belongs in the footer nav. `columns` render side by side on wide viewports and stack
    below; `lines` are the full-width one-liners underneath. Every string is escaped at
    render (untrusted author text); the caps keep the panel a panel, not a page."""

    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, max_length=MAX_FOOTER_TITLE)
    columns: list[list[str]] = Field(default_factory=list, max_length=MAX_FOOTER_COLUMNS)
    lines: list[str] = Field(default_factory=list, max_length=MAX_FOOTER_LINES)

    @field_validator("columns")
    @classmethod
    def _columns_bounded(cls, v: list[list[str]]) -> list[list[str]]:
        for i, col in enumerate(v):
            if len(col) > MAX_FOOTER_PARAGRAPHS:
                raise ValueError(f"column {i}: at most {MAX_FOOTER_PARAGRAPHS} paragraphs")
            for j, p in enumerate(col):
                if len(p) > MAX_FOOTER_PARAGRAPH_CHARS:
                    raise ValueError(
                        f"column {i} paragraph {j}: at most {MAX_FOOTER_PARAGRAPH_CHARS} characters"
                    )
        return [[p.strip() for p in col if p.strip()] for col in v]

    @field_validator("lines")
    @classmethod
    def _lines_bounded(cls, v: list[str]) -> list[str]:
        for j, p in enumerate(v):
            if len(p) > MAX_FOOTER_PARAGRAPH_CHARS:
                raise ValueError(f"line {j}: at most {MAX_FOOTER_PARAGRAPH_CHARS} characters")
        return [p.strip() for p in v if p.strip()]


class SiteSettingsRead(BaseModel):
    """Public read shape — footer + structured data consume contact info; the
    root loader consumes the icon-set URLs for the header mark + the favicon links.

    The `icon_*` / `favicon_*` URL fields are the served URLs (computed by the router
    from the stored storage keys), NOT the raw keys — so the frontend drops them
    straight into `<img>` / `<link rel="icon">`. All optional: none set → null → the
    frontend falls back to the bundled Tailor default assets. (The legacy `logo_*`
    columns are superseded — dormant in the DB, not exposed here.)
    """

    model_config = ConfigDict(from_attributes=True)

    # Intrinsic dimensions for the media referenced by `galleries` (MEDIA-DIM).
    # DERIVED AT READ TIME, never stored, and this is the whole point of the shape.
    #
    # The logo wall renders from this payload in SSR (`gallery-render.logoImg`), and
    # `?h=` preserves each logo's own aspect — so without dimensions the browser
    # reserves a zero-width box for every logo (measured: all 22). The obvious move is
    # to put width/height inside `GalleryItem`, and it is a trap: that schema is
    # `extra="forbid"` and the workbench round-trips the binding straight back through
    # `PUT /api/site-settings`, so derived values would be WRITTEN into the stored
    # `site_settings.galleries` jsonb and go stale the moment an image is replaced. A
    # sidecar keyed off media id cannot go stale, and costs no extra round trip — the
    # SSR already reads this endpoint exactly once per render.
    #
    # Scoped to ids this payload ALREADY discloses, deliberately. A whole-library
    # `GET /api/media/dimensions` would make every id in the library publicly
    # enumerable, and `GET /api/media/{id}` is public — so an image uploaded but never
    # placed would become fetchable. This shape never raises that question (Orly).
    #
    # An id whose dimensions are unknown is ABSENT from the map, never zero: the
    # renderer's test is "is it here", and a zero would put `width="0"` in real markup.
    media_dimensions: dict[str, MediaDimensions] = Field(
        default_factory=dict,
        description=(
            "Intrinsic dimensions for media referenced by `galleries`, keyed by media id. "
            "Derived at read time. Ids whose dimensions are unknown are ABSENT from this "
            "map, never zero — so a consumer tests for presence and emits no width/height "
            "when missing."
        ),
    )

    # Site title — the site's name; drives the header wordmark + every page <title>.
    site_title: str | None
    # The lockup's second line (John, 2026-08-01). Renders ONLY in the site-name lockup
    # (header + hero identity) — never in <title>, JSON-LD or the feed title, which want
    # the site's NAME. Null → the lockup is one line.
    site_subtitle: str | None
    # BACKLOG-0270 — the <title> tail, when set, in place of the name. Null = the name.
    title_suffix: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0270 — what every page's <title> ends with, in place of the site name "
            "(site_title + site_subtitle), when set. <title> only: the header wordmark, "
            "JSON-LD names, footers and feed titles keep the name. Null means the title "
            "ends with the name."
        ),
    )
    contact_email: str | None
    contact_phone: str | None
    address_line1: str | None
    address_line2: str | None
    address_city: str | None
    address_region: str | None
    address_postal_code: str | None
    address_country: str | None
    # BACKLOG-0500 — the Organization's `areaServed`; null = not stated.
    area_served: str | None = None
    # BACKLOG-0511 — the footer's background photograph (a media id); null = the brand band.
    footer_image_media_id: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0511 — the media id of the photograph behind the footer, rendered as a "
            "rendition under the house scrim with the footer's light text set. Null = the "
            "footer is the brand band, unchanged."
        ),
    )
    # BACKLOG-0559 — the 404 page's picture (a media id); null = a brand band.
    not_found_media_id: str | None = None
    # IANA timezone name, or null when unconfigured. Consumers must treat null as
    # "unknown" rather than defaulting to UTC (PQ-5).
    site_timezone: str | None
    # BACKLOG-0209 — the byline for operator-owned pages nobody bylined; null = none (those
    # pages fall back to the Organization, never the operator's name).
    default_byline: str | None = None
    # BACKLOG-0101 — the wordmark on every route (public, /login, /workbench). Null = as typed /
    # the face's own tracking.
    wordmark_case: WordmarkCase | None = None
    wordmark_tracking_em: float | None = None

    # GA4 measurement ID (GA-01) — the Commerce tab's third integration field. Null =
    # GA not configured; the public render path emits no gtag script at all in that case
    # (GA-02). A present value is always shaped `G-XXXXXXXXXX` (validated on write below).
    ga_measurement_id: str | None

    # Brand palette (HERO-01) — always present (NOT NULL columns), so required.
    brand_primary: str
    brand_secondary: str
    brand_background: str
    brand_text: str
    # BACKLOG-0546 — NULL = today's full 70% wash.
    hero_scrim_shape: HeroScrimShape | None = None
    hero_scrim_strength: int | None = None
    hero_column_title: bool | None = None  # NULL = shown (the 2026-08-11 canon)
    drop_cap: bool | None = None  # BACKLOG-0549 — NULL = on (the 2026-07-27 canon)
    heading_align: HeadingAlign | None = None  # BACKLOG-0554 — NULL = centred (2026-07-01)
    link_color: LinkColor | None = None  # BACKLOG-0577 — NULL = the accessible blue
    blog_lead_card: bool | None = None  # BACKLOG-0577 — NULL = off (today's blog index)

    # Site icon set (ICON-01) — served URLs (router maps from the stored keys).
    icon_mark: str | None = None  # served URL — header mark (SVG or PNG, as-is)
    icon_mark_mime: str | None = None  # 'image/svg+xml' | 'image/png' | …
    favicon_ico: str | None = None  # served URL — multi-res .ico (always set once any icon is)
    favicon_svg: str | None = None  # served URL — SVG favicon (only when the source is SVG)
    apple_touch_png: str | None = None  # served URL — 180×180 PNG
    icon_alt: str | None = None

    # Social links (FOOTERNAV) — ordered {platform, url} the footer renders as
    # brand-icon links. Always a list (NOT NULL '[]' default), so an instance with
    # no social presence yields [] and the footer simply omits the row.
    social_links: list[SocialLink] = Field(default_factory=list)

    # Site-level feed/gallery bindings (BIND-01) — the ONE registry a page places from by
    # name (an Image block's gallery_name, a feed's loop token). Always a list; an instance
    # with none configured yields [].
    feeds: list[FeedBinding] = Field(default_factory=list)
    # BACKLOG-0535: stored rss bindings the fetch guard refuses by host, named for the editor.
    feed_problems: list[FeedProblem] = Field(default_factory=list)
    galleries: list[GalleryBinding] = Field(default_factory=list)
    footer_text: FooterText | None = None  # FOOT-01

    updated_at: datetime


class SiteSettingsUpdate(BaseModel):
    """Admin update — full desired set; an omitted/null field clears that value.

    Deliberately loose on shape (these are display values the admin publishes, not
    auth inputs): the client mirrors light format checks, the backend trims and
    stores. No business rule is encoded twice.

    `extra="forbid"` (Cesar's v1.1.10 review): an unknown key is a 422, never a silently ignored
    one. Several fields here reach an inline <style>, so a misspelt one ("link_colour") saving as
    "nothing changed" with a 200 is the dishonest answer. Checked 2026-12-02: no client sends
    extras. The Workbench form's keys are derived from this model (site-settings-form.ts
    ContactForm), and the seed, the tools/ scripts and every e2e send named keys only.
    """

    model_config = ConfigDict(extra="forbid")

    site_title: str | None = None
    site_subtitle: str | None = None
    # BACKLOG-0270 — absent = unchanged (the router's exclude_unset PATCH); blank or null
    # clears it. Trimmed and capped at TITLE_SUFFIX_MAX by `_title_suffix` below.
    title_suffix: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0270 — what every page's <title> ends with, in place of the site name. "
            f"Trimmed; blank clears it to null; at most {TITLE_SUFFIX_MAX} characters."
        ),
    )
    contact_email: str | None = None
    contact_phone: str | None = None
    address_line1: str | None = None
    address_line2: str | None = None
    address_city: str | None = None
    address_region: str | None = None
    address_postal_code: str | None = None
    address_country: str | None = None
    # BACKLOG-0500 — a place name ('Worldwide'); trimmed, blank clears it like the contact fields.
    area_served: str | None = Field(default=None, max_length=200)
    # BACKLOG-0511 — a media id, shape-checked here and checked to exist by the router.
    footer_image_media_id: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0511 — the media id of the footer's background photograph. Must name a "
            "library image (422 otherwise); blank or null clears it, and the footer is the brand "
            "band again. Editor tier, like every field here."
        ),
    )
    # BACKLOG-0559 — the 404 picture: a media id, shape-checked here, existence in the router.
    not_found_media_id: str | None = Field(
        default=None,
        description=(
            "BACKLOG-0559 — the media id of the picture on the site's 404 page. Must name a "
            "library image (422 otherwise); blank or null clears it, and the 404 shows a brand "
            "band."
        ),
    )
    site_timezone: str | None = None
    # BACKLOG-0209 — a display name (trimmed; blank clears it, like the contact fields).
    # Absent = unchanged (the router's exclude_unset PATCH), so a tab that does not send it
    # never wipes it. Capped: it is printed into every operator-owned post's byline.
    default_byline: str | None = Field(default=None, max_length=120)
    # BACKLOG-0101 — absent = unchanged (exclude_unset); null or "" = as typed. Any other value
    # is a 422: it lands in an inline <style>, so it is an enum, never CSS.
    wordmark_case: WordmarkCase | Literal[""] | None = None
    # BACKLOG-0101 — em, bounded; absent = unchanged; null = the face's own tracking.
    wordmark_tracking_em: float | None = Field(
        default=None, ge=WORDMARK_TRACKING_MIN, le=WORDMARK_TRACKING_MAX
    )

    # GA4 measurement ID (GA-01) — None means "leave unchanged" (consistent with the
    # full-replace contact model above); a present empty string clears it to null (see
    # `_valid_ga_measurement_id` below), matching `_clean`'s blank-to-null contact-field
    # convention even though this field is validated here rather than by `_clean` in the
    # router (it must reject a malformed shape with a 422, which `_clean` cannot do).
    ga_measurement_id: str | None = None

    # Brand palette (HERO-01) — None means "leave unchanged" (consistent with the
    # full-replace contact model), but a brand colour must NEVER be nulled: the
    # columns are NOT NULL, so the router keeps the existing value on None and
    # never writes a blank. A present value must be a strict 6-hex string.
    brand_primary: str | None = None
    brand_secondary: str | None = None
    brand_background: str | None = None
    brand_text: str | None = None
    # BACKLOG-0546 — absent = unchanged (exclude_unset); null or "" = today's full 70% wash.
    # Anything else is a 422: both land in an inline <style>.
    hero_scrim_shape: HeroScrimShape | Literal[""] | None = None
    hero_scrim_strength: int | None = Field(
        default=None, ge=HERO_SCRIM_STRENGTH_MIN, le=HERO_SCRIM_STRENGTH_MAX, strict=True
    )
    # BACKLOG-0546 — the in-column title under an image hero. Absent = unchanged; null = shown;
    # false = dropped. Strict: a string "false" is a 422, never truthy text.
    hero_column_title: bool | None = Field(default=None, strict=True)
    # BACKLOG-0549 — the lead drop cap. Absent = unchanged; null = on; false = off. Strict.
    drop_cap: bool | None = Field(default=None, strict=True)
    # BACKLOG-0554 — absent = unchanged; null or "" = centred; 'left' = left. Anything else 422s.
    heading_align: HeadingAlign | Literal[""] | None = None
    # BACKLOG-0577 — absent = unchanged; null or "" = the accessible blue; 'brand' = the brand
    # primary where it reads on the ground. Anything else 422s: it chooses an inline <style> value.
    link_color: LinkColor | Literal[""] | None = None
    # BACKLOG-0577 — the blog's wide lead card. Absent = unchanged; null or false = off; true = on.
    blog_lead_card: bool | None = Field(default=None, strict=True)

    # Social links (FOOTERNAV) — None means "leave unchanged" (consistent with the
    # full-replace contact model); a present list is the FULL desired set (the Site
    # tab sends every row, so an empty list clears them). Each element is validated
    # by SocialLink (platform enum + https url); the list is one link per URL, at most two per
    # platform (BACKLOG-0191, 0522).
    social_links: list[SocialLink] | None = None
    footer_text: FooterText | None = (
        None  # FOOT-01 — absent = unchanged, null = clear (the file's PATCH contract)
    )

    @field_validator("social_links")
    @classmethod
    def _no_duplicate_urls(cls, v: list[SocialLink] | None) -> list[SocialLink] | None:
        """One link per URL, not per platform (BACKLOG-0191, John 2026-09-21: "allow multiple
        profiles from a single channel"). The old one-icon-per-platform rule was a rendering
        convenience promoted into a data rule, and it said something untrue about a brand
        with a shop account and a founder account. A repeated URL is still a client bug and
        422s; a platform linked twice is fine — but then EVERY row of that platform must carry
        a label, or two icons would share one accessible name (PQ-6, the 0158 shape).

        None = unchanged (skip). A present list is the full desired set.
        """
        if v is None:
            return v
        seen_urls: set[str] = set()
        per_platform: dict[str, int] = {}
        for link in v:
            if link.url in seen_urls:
                raise ValueError(f"duplicate social link url: {link.url}")
            seen_urls.add(link.url)
            per_platform[link.platform] = per_platform.get(link.platform, 0) + 1
            if per_platform[link.platform] > MAX_LINKS_PER_PLATFORM:
                raise ValueError(
                    f"{link.platform} can be linked at most two times"
                )
        for link in v:
            if per_platform[link.platform] > 1 and not link.label:
                raise ValueError(
                    f"{link.platform} is linked more than once — give each profile a label"
                )
        return v

    # Site-level feed/gallery bindings (BIND-01) — None means "leave unchanged"; a present
    # list is the full desired set, same full-replace contract as social_links above.
    feeds: WrittenFeedBindings | None = Field(default=None, max_length=MAX_SITE_FEEDS)
    galleries: list[GalleryBinding] | None = Field(default=None, max_length=MAX_SITE_GALLERIES)

    @field_validator("feeds")
    @classmethod
    def _no_duplicate_feed_names(cls, v: list[FeedBinding] | None) -> list[FeedBinding] | None:
        """No two site-level feeds share a name.

        A page places a feed BY NAME (the loop token) — a duplicate name would make that
        reference ambiguous (which one?) in a way a page's own old page-scoped list never
        had to worry about (self-contained; an author would notice their own duplicate).
        A site-level name is looked up from anywhere, so this 422s rather than silently
        shadowing the earlier entry.
        """
        if v is None:
            return v
        seen: set[str] = set()
        for binding in v:
            if binding.name in seen:
                raise ValueError(f"duplicate feed name: {binding.name}")
            seen.add(binding.name)
        return v

    @field_validator("galleries")
    @classmethod
    def _no_duplicate_gallery_names(
        cls, v: list[GalleryBinding] | None
    ) -> list[GalleryBinding] | None:
        """No two site-level galleries share a name — same reasoning as feeds above."""
        if v is None:
            return v
        seen: set[str] = set()
        for binding in v:
            if binding.name in seen:
                raise ValueError(f"duplicate gallery name: {binding.name}")
            seen.add(binding.name)
        return v

    @field_validator(*_BRAND_FIELDS)
    @classmethod
    def _strict_hex(cls, v: str | None) -> str | None:
        """Reject any present brand colour that is not a literal `#RRGGBB`.

        This is the edge half of the injection defence (AC-3): the value is later
        interpolated into an inline `<style>` block, so a non-hex string is a
        CSS-injection vector, not just bad data. None is allowed (= unchanged);
        anything present must match the strict shape or this raises → 422. The
        text×background contrast rule (AC-2) lives in the router, not here — the
        schema can't see the current row to resolve an unchanged side of the pair.
        """
        if v is not None and not _HEX_COLOR.match(v):
            raise ValueError("brand colours must be a 6-digit hex like #1E2A38")
        return v

    @field_validator("wordmark_tracking_em")
    @classmethod
    def _wordmark_tracking(cls, v: float | None) -> float | None:
        """Round to the thousandth: it is printed as `0.080em`, and a float's tail
        (0.08000000000000002) must never reach the page or make two equal values unequal."""
        return None if v is None else round(v, 3)

    @field_validator("footer_image_media_id", "not_found_media_id")
    @classmethod
    def _footer_image_is_a_uuid(cls, v: str | None) -> str | None:
        """A uuid or blank, never anything else: the id reaches a CSS `url()` on every page, so
        the shape is the injection defence as well as the data check (the frontend checks it
        again before it interpolates)."""
        if v is None or not v.strip():
            return None
        try:
            return str(uuid.UUID(v.strip()))
        except ValueError:
            raise ValueError("a picture must be a media id (a uuid)") from None

    @field_validator("title_suffix")
    @classmethod
    def _title_suffix(cls, v: str | None) -> str | None:
        """Trim, then blank → None, then cap — in that order.

        Blank must be UNSET rather than a suffix of "": the frontend would print "Page • " in
        every tab. The cap is measured AFTER the trim so stray padding is never the reason a
        save is refused. The router's `_clean` trims again; that is idempotent, not a conflict.
        """
        if v is None:
            return None
        text = v.strip()
        if not text:
            return None
        if len(text) > TITLE_SUFFIX_MAX:
            raise ValueError(f"title suffix must be at most {TITLE_SUFFIX_MAX} characters")
        return text

    @field_validator("site_timezone")
    @classmethod
    def _known_iana_zone(cls, v: str | None) -> str | None:
        """Reject a timezone the system cannot resolve.

        Stored unvalidated, a typo'd zone is a defect that surfaces LATER and far from
        its cause: every datetime rendered against it falls back or throws, on a surface
        (an event's start time) where being an hour wrong looks like real data rather
        than a bug. Checking at the edge makes it a 422 the operator sees while typing.

        `""` normalises to None — a cleared field is UNSET, not a zone named "". Only an
        IANA NAME is accepted; an offset like "-08:00" is deliberately not, because an
        offset cannot express DST and would be wrong for half the year.
        """
        if v is None:
            return None
        name = v.strip()
        if name == "":
            return None
        if name not in available_timezones():
            raise ValueError(f"unknown timezone: {name!r} (expected an IANA name)")
        return name

    @field_validator("ga_measurement_id")
    @classmethod
    def _valid_ga_measurement_id(cls, v: str | None) -> str | None:
        """Reject anything but GA4's real measurement-ID shape (PQ-21).

        Same technique as `_known_iana_zone` above and gallery-name's `SLUG_REGEX`
        (schemas/galleries.py): `""` normalises to None (a cleared field is UNSET, not an
        ID of length zero) so the Commerce tab can save an empty field without a 422; any
        other value must match `G-XXXXXXXXXX` or this raises a clean, field-scoped 422 the
        frontend shows inline rather than a raw validation dump.
        """
        if v is None:
            return None
        value = v.strip()
        if value == "":
            return None
        if not GA_MEASUREMENT_ID_REGEX.match(value):
            raise ValueError(
                f"invalid GA4 measurement ID: {value!r} (expected a shape like G-ABC1234DEF)"
            )
        return value
