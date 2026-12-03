"""SQLAlchemy ORM model for `site_settings` — the per-instance singleton config.

One row (id = 1) holds the site-wide settings the Editor's **Site** tab manages and
the public surface consumes: published contact info (footer + schema.org NAP for
AEO) and — later — the brand-logo asset references. Singleton by a CHECK (id = 1):
there is exactly one config record per generated instance.

The canonical DDL and the seed of the id=1 row live in the Alembic migration; this
mirrors it for the SQLite test path (`Base.metadata.create_all`), as the other
models do.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, CheckConstraint, DateTime, Float, Integer, String, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class SiteSettings(Base):
    """Per-instance singleton (id = 1). Published contact info (+ future branding).

    Contact fields are nullable — a fresh instance has no contact info until the
    admin fills it in on the Site tab. The structured address (not one free-text
    blob) is what lets the public surface emit schema.org PostalAddress / NAP.
    """

    __tablename__ = "site_settings"
    __table_args__ = (CheckConstraint("id = 1", name="site_settings_singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)

    # Site title — the site's NAME (the SAME value as the scaffold PUBLIC_SITE_NAME,
    # John 2026-06-29). Editable here; drives the header wordmark AND every page's
    # <title> as "Page Title • Site Title". NULL → the frontend falls back to
    # PUBLIC_SITE_NAME, so a freshly seeded instance still has a correct title.
    site_title: Mapped[str | None] = mapped_column(String, nullable=True)

    # The second HALF of the site's name (John, 2026-08-07, ADR-0069). Set as the lockup's
    # second line — smaller and lighter, optically justified to the name's width — but that
    # line break is PRESENTATION. The value is part of the name, so `<title>`, the
    # Organization JSON-LD name, the feed titles and both footers all print
    # `site_title + ' ' + site_subtitle`, joined once in the frontend's `lib/site-name`.
    #
    # REVERSES the 2026-08-01 rule this comment used to carry ("NOT a second name … all stay
    # `site_title` alone"). That held only while every subtitle was a tagline; the first real
    # client — "Bloom" + "Integrated Health" — is a name in two parts, and the split made the
    # footer and every page title name a company that does not exist. A site that wants a
    # tagline has no field for one, which is deliberate: see the ADR.
    #
    # NULL → the lockup is one line and the wordmark is the title alone, exactly as before.
    site_subtitle: Mapped[str | None] = mapped_column(String, nullable=True)

    # BACKLOG-0270 (John, 2026-09-30) — what a page's <title> ends with, INSTEAD of the name
    # above, when set. The name (title + subtitle) is sized for the lockup and the
    # Organization; a title wants something short enough to survive a search result's width.
    # Without this field the only fix for a long title tail was a shorter lockup — a brand mark
    # forced to double as an SEO title. <title> ONLY: the wordmark, JSON-LD names, footers and
    # feed titles keep the name. NULL → titles end with the name, as before.
    title_suffix: Mapped[str | None] = mapped_column(String, nullable=True)

    # Published contact info (footer + schema.org Organization/LocalBusiness NAP).
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True)
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True)
    address_line1: Mapped[str | None] = mapped_column(String, nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String, nullable=True)
    address_city: Mapped[str | None] = mapped_column(String, nullable=True)
    address_region: Mapped[str | None] = mapped_column(String, nullable=True)
    address_postal_code: Mapped[str | None] = mapped_column(String, nullable=True)
    address_country: Mapped[str | None] = mapped_column(String, nullable=True)
    # Where the business serves, as a place name ('Worldwide', 'Sarasota County'): the
    # Organization's `areaServed` (BACKLOG-0500). For a business that ships anywhere and has no
    # public address, this is the honest answer to "where", where the address would be empty.
    area_served: Mapped[str | None] = mapped_column(String, nullable=True)
    # The site's IANA timezone ('America/Los_Angeles'). NULL = not configured, which is a
    # first-class state: a surface that needs it says so rather than assuming UTC and
    # rendering the wrong hour (ADR-0058 §4). An IANA NAME, never an offset — an offset
    # cannot express DST, so '-08:00' is wrong from March.
    site_timezone: Mapped[str | None] = mapped_column(String, nullable=True)
    # The byline for a page the agency/admin OPERATOR account owns and nobody bylined
    # (BACKLOG-0209). On a client build the operator is JHC, not the client's author, so its
    # own name must never reach a public byline; this is the client's name to use instead
    # ("Heather Reilly Hiemstra"). NULL → such pages fall back to the Organization, never to
    # the operator. A display name only, never an email.
    default_byline: Mapped[str | None] = mapped_column(String, nullable=True)

    # BACKLOG-0101 — the wordmark's case and tracking, as DATA, so they reach every route the
    # name renders on: the public header and hero, AND /login and /workbench, which no site layer
    # can reach (ADR-0076, unchanged). A client mark set in a hand-edited app.scss (Bloom's
    # "BLOOM") was lost by every rebuild; a column travels in the export. Both NULL = the name as
    # typed at the face's own tracking — every existing site, byte-for-byte (PP-8).
    #   wordmark_case        — 'uppercase' | 'lowercase' | NULL (as typed). An enum, never CSS:
    #                          it is printed into an inline <style> (the validation IS the defence).
    #   wordmark_tracking_em — letter-spacing in em, −0.05 … 0.30, or NULL (the face's own).
    wordmark_case: Mapped[str | None] = mapped_column(String, nullable=True)
    wordmark_tracking_em: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Brand palette (HERO-01 Part A, ADR-0025 "Navy & Cognac"). The four
    # author-editable brand tokens — the runtime source for the `:root` custom
    # properties root.tsx interpolates per request. Unlike contact info these are
    # NOT NULL and seeded with the WCAG-complete Tailor defaults: a site always
    # has a palette to render from (no unstyled cold path). Each value is held as
    # a strict 6-hex string, validated at the edge (SiteSettingsUpdate) — that
    # format check is both the data-quality gate AND the CSS-injection defence,
    # since these strings are interpolated into an inline <style> block (Orly).
    brand_primary: Mapped[str] = mapped_column(String, nullable=False, server_default="#1E2A38")
    brand_secondary: Mapped[str] = mapped_column(String, nullable=False, server_default="#B06B3C")
    brand_background: Mapped[str] = mapped_column(String, nullable=False, server_default="#F7F4ED")
    brand_text: Mapped[str] = mapped_column(String, nullable=False, server_default="#585C64")

    # BACKLOG-0546 — the image hero's scrim, as data. Both NULL = today's full 70% wash of the
    # brand primary, byte-for-byte (root.tsx emits nothing). Closed enum + bounded integer: both
    # reach an inline <style>, so the schema's shape check is the CSS-injection defence.
    #   hero_scrim_shape    — 'full' | 'gradient' | NULL ('full').
    #   hero_scrim_strength — 0 … 90 percent, or NULL (70). Raised at render to the AA floor.
    hero_scrim_shape: Mapped[str | None] = mapped_column(String, nullable=True)
    hero_scrim_strength: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # BACKLOG-0546 — the in-column page title under an image hero: NULL/true = shown (the
    # 2026-08-11 canon, every site today), false = dropped (the content opens with its own words).
    hero_column_title: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # BACKLOG-0549 — the lead section's drop cap: NULL/true = on (John, 2026-07-27, every site
    # today), false = off (a site that should not read as a book).
    drop_cap: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # BACKLOG-0554 — section headings, block titles and FAQ questions: NULL = centred (John,
    # 2026-07-01, every site today), 'left' = set left. An enum, never CSS.
    heading_align: Mapped[str | None] = mapped_column(String, nullable=True)
    # BACKLOG-0577 — content links: NULL = the accessible blue (every site before v1.1.10),
    # 'brand' = the brand primary where it reads as text on the ground, else the blue. An enum.
    link_color: Mapped[str | None] = mapped_column(String, nullable=True)
    # BACKLOG-0577 — the blog index's wide lead card (0564): NULL/false = off (today's index),
    # true = the newest post leads page 1 as a wide card at desktop.
    blog_lead_card: Mapped[bool | None] = mapped_column(Boolean, nullable=True)

    # Brand logo (SITE-LOGO-01). One upload → three server-rendered variants.
    # These hold the variants' server-generated STORAGE KEYS (not URLs) — the
    # router computes the served URL via the logo serve route at read time, the
    # same indirection media uses (so swapping local↔Storage Box never rewrites
    # stored rows). All nullable: a fresh instance / a cleared logo has none,
    # and the header falls back to the brand dot, the favicon to its SVG.
    # Variant storage keys (header WebP ×1/×2, favicon PNG); source upload uuid;
    # editable alt text (defaults to site name); source dims for honest provenance.
    logo_header_1x: Mapped[str | None] = mapped_column(String, nullable=True)
    logo_header_2x: Mapped[str | None] = mapped_column(String, nullable=True)
    logo_favicon: Mapped[str | None] = mapped_column(String, nullable=True)
    logo_source: Mapped[str | None] = mapped_column(String, nullable=True)
    logo_alt: Mapped[str | None] = mapped_column(String, nullable=True)
    logo_source_width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    logo_source_height: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Icon set (ICON-01) — SUPERSEDES the raster logo above (kept dormant, not
    # dropped). Server-generated STORAGE KEYS (not URLs); the router computes the
    # served URL at read time. The header MARK is served as-is (SVG or PNG); the
    # favicon set is generated — a multi-resolution .ico is ALWAYS produced, the
    # SVG favicon is kept when the source is SVG (crisp on modern browsers), and an
    # apple-touch PNG covers iOS. PWA manifest icons (192/512) are deferred. All
    # nullable: a fresh instance falls back to the bundled Tailor defaults until the
    # seed or admin populates them.
    icon_mark: Mapped[str | None] = mapped_column(String, nullable=True)
    icon_mark_mime: Mapped[str | None] = mapped_column(String, nullable=True)
    favicon_ico: Mapped[str | None] = mapped_column(String, nullable=True)
    favicon_svg: Mapped[str | None] = mapped_column(String, nullable=True)
    apple_touch_png: Mapped[str | None] = mapped_column(String, nullable=True)
    icon_alt: Mapped[str | None] = mapped_column(String, nullable=True)

    # Social links (FOOTERNAV) — an ordered list of {platform, url} the public
    # footer renders as brand-icon links. Platform is constrained to a SUPPORTED
    # set (facebook/instagram/linkedin to start) at the API edge — only platforms
    # we ship an icon for; the set extends without a migration by adding a glyph +
    # widening the schema literal. An opaque jsonb document, the SAME trust posture
    # as pages.galleries: shape (platform enum, url safety, no duplicate platform)
    # is enforced by SiteSettingsUpdate at the edge, not the DB. Dialect-aware like
    # galleries: JSONB on Postgres, portable JSON on the SQLite test path; Python
    # `default=list` fills test inserts, the migration sets the `'[]'` server default.
    social_links: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )

    # Google Analytics 4 measurement ID (GA-01). Public, not a secret — it identifies the GA4
    # property a page's gtag calls report into, the same trust level as a site's own domain
    # name. No encryption, no credential vault: contrast with the email module's `PUT
    # /credential` keystore, which exists to AEAD-encrypt and live-verify a PROVIDER SECRET
    # key, neither of which applies here. NULL = GA not configured for this instance, and is
    # the ONLY state in which the public render path may emit no gtag script at all (GA-02).
    # Shape (`^G-[A-Z0-9]{10}$`) is validated at the API edge (SiteSettingsUpdate), not here —
    # same split as site_timezone's IANA-name check.
    ga_measurement_id: Mapped[str | None] = mapped_column(String, nullable=True)

    # FOOT-01 (0.9.52) — the footer fine print: {title, columns[][], lines[]}. NULL = no panel.
    # JSONB on Postgres, portable JSON on the SQLite test path, like the bindings above.
    footer_text: Mapped[dict[str, object] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"), nullable=True
    )
    # BACKLOG-0511 — the footer's background photograph: a media row's id, the shape of
    # `pages.hero_media_id`. NULL = today's footer, the brand band. Named in media_referrers, so
    # the row cannot be deleted from under it.
    footer_image_media_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # BACKLOG-0559 — the 404 page's picture (a media id); NULL = a brand band. Named in
    # media_referrers, so the library will not delete it from under the page.
    not_found_media_id: Mapped[str | None] = mapped_column(String, nullable=True)

    # Site-level feed and gallery bindings (BIND-01, John 2026-08-17). Feeds and galleries
    # used to be `pages.feeds` / `pages.galleries` — one config per page, invisible to every
    # other page. John's call: configure once, place on any page, the way a media item
    # already works (upload once, reference by media_id from anywhere). These columns are
    # the ONE registry going forward; a page no longer owns its own list — it only PLACES a
    # binding by name (an Image block's `gallery_name`, a feed's loop token). The block-level
    # placement mechanism is unchanged; only where the name resolves TO moved here.
    #
    # `pages.feeds` / `pages.galleries` are NOT dropped by this migration — cleared (emptied)
    # after their contents are copied up here, kept as inert dead columns for one release in
    # case a rollback is ever needed. See the BIND-01 migration for the copy-up + the
    # name-collision handling (two pages both had a "reviews" feed — the migration
    # auto-suffixes the second and reports every collision it resolved).
    #
    # Same shape as `social_links` in every respect: opaque jsonb, validated at the API edge
    # by the EXISTING FeedBinding/GalleryBinding schemas (schemas/feeds.py, schemas/galleries.py
    # — unchanged, only the container moved), dialect-aware (JSONB on Postgres, portable JSON
    # on the SQLite test path), Python `default=list` for test inserts, migration sets `'[]'`.
    feeds: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )
    galleries: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
        onupdate=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<SiteSettings id={self.id} contact_email={self.contact_email!r}>"
