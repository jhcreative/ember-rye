"""SQLAlchemy ORM model for the `pages` table.

PRD §5.2A and S2-CMS-01 AC-CMS01.01 specify the schema. This module is the
ORM mapping; the canonical DDL — including the partial unique index, the
updated_at trigger, and the seed home row — lives in the Alembic migration
that creates the table. Keeping the DDL in the migration (not in the ORM
model) is deliberate:

  - The migration is immutable history; the ORM model is the live API.
  - Triggers and partial indexes don't round-trip cleanly through Alembic
    autogenerate, so writing them once in the migration is more honest than
    re-deriving them on every autogenerate.
  - The model below mirrors the DDL accurately enough for routers and tests
    to read/write rows correctly. It is NOT the source of truth for the
    invariants — the database is.

Threat-model note: admin-authored html/js/scss is stored raw. Per ADR-0005
the scoping pass at render time mitigates cross-page leakage; per the threat
model T-T1 (stored XSS) is accepted under the "admin is trusted; this is
wp-admin for one operator" posture. The pages CRUD surface is admin-only
for writes (AC-CMS01.09), so untrusted callers cannot reach this storage.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, func, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class Page(Base):
    """A single page record — three-buffer body (html/js/scss) + ordering metadata.

    Field-by-field, with the AC line each comes from:

      id           — uuid pk, server-default `gen_random_uuid()`. AC-CMS01.01.
      slug         — unique, NOT NULL. Reserved-list and shape rules enforced
                     by the schema validator + router (core/pages.py is the
                     single source of truth for both rules — DRY per PQ-4).
      title        — NOT NULL. Rendered as the menu label and the <title> tag.
      html, js,    — NOT NULL, default '' (empty string, not NULL — distinguishes
      scss           "intentionally empty buffer" from a nullable). The scoping
                     pass in CMS-03 reads these.
      sort_order   — int, default 0. Manual ordering; non-home pages only. The
                     home row's sort_order is meaningless (home is implicit-first).
      is_home      — bool, default false. Partial unique index ensures at most
                     one row has is_home=true. The seed migration creates that
                     one row; AC-CMS01.07 rejects deletes targeting it.
      status       — 'draft' | 'published'. New pages are 'draft' (invisible to
                     the public read endpoints) until an admin publishes them.
                     The home row is always 'published'. See the column comment.
      author,      — operator emails: who created the page (set once) and who
      last_edited_by last saved it (rewritten on every update). Nullable on rows
                     pre-dating authorship tracking. See the column comment.
      created_at,  — timestamptz with server defaults. updated_at is trigger-
      updated_at     updated on UPDATE — the trigger lives in the migration.
      published_at — nullable timestamptz, set once on first publish (BLOG-06).
                     NOT trigger-managed, NOT re-dated by edits; editor-settable.
                     See the column comment for the full contract.
      first_published_at — nullable timestamptz, set once by the server on the
                     first publish; never editable (BACKLOG-0259).

    Type-annotations use SQLAlchemy 2.0's `Mapped[...]` form, which gives
    static type checkers (mypy strict, per pyproject) the right column types
    on instance attributes. ADR-0001 pinned SQLAlchemy 2.0 explicitly.
    """

    __tablename__ = "pages"

    # Why both server_default AND default: Postgres production gets the
    # gen_random_uuid()/now() server-side defaults via the migration; the
    # Python-side `default=` lets the test suite (which uses aiosqlite via
    # Base.metadata.create_all instead of running the migration) still get
    # values. The two are equivalent for IDs and equivalent-to-within-a-clock-
    # tick for timestamps. See tests/conftest.py for why the test suite does
    # not run the Postgres migration.
    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )
    # slug is NO LONGER globally unique (UPM-01 / ADR-0010). Uniqueness is now
    # composite and partial: unique among top-level pages (parent_id IS NULL),
    # and unique among siblings under a given parent. Those two partial unique
    # indexes live in the migration (they use `postgresql_where`, which does not
    # round-trip to the SQLite test path — same reason the home partial index is
    # migration-only). Declaring `unique=True` here would build a *global*-unique
    # index on SQLite that behaves differently from production — a dishonest test
    # path — so it is deliberately absent. App-layer uniqueness is enforced in
    # the router (scoped by parent) and is what the test suite exercises.
    slug: Mapped[str] = mapped_column(String, nullable=False, index=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    # parent_id — the one-level hierarchy (UPM-01). NULL = top-level page (a
    # top-nav item; a pillar if it has children). Non-NULL = a child of that
    # top-level page. The "parent must itself be top-level" + "a page with
    # children cannot be given a parent" invariants are enforced at the DB by
    # the `pages_one_level_trigger` (migration) AND at the app layer (router) —
    # defense in depth, Orly's standard. ON DELETE RESTRICT: deleting a pillar
    # with children is blocked (409 HAS_CHILDREN), never a silent cascade (PQ-5).
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("pages.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    html: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    js: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    scss: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # feeds — the page's RSS/feed bindings (Plan 1). A jsonb list of FeedBinding
    # dicts ({name, kind, url, count}); shape is validated by the Pydantic schema
    # at the API edge (schemas/feeds.FeedBinding), so the column itself is an
    # opaque jsonb document — the same trust posture as the html/js/scss buffers
    # (admin/agency-authored, validated at the boundary). The binding is the ONLY
    # place a feed URL is stored, which is what lets the fetch endpoint resolve
    # URLs from the page (never from the caller) — the SSRF defense.
    #
    # Dialect-aware like the rest of this model: JSONB on Postgres (production),
    # the portable JSON type on SQLite (the test path uses Base.metadata.create_all,
    # which cannot emit JSONB). Python-side `default=list` fills the column for the
    # test inserts; the migration sets the Postgres `'[]'::jsonb` server default.
    feeds: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )
    # galleries — the page's AEO photo-gallery bindings (GALLERY-01 / ADR-0021).
    # A jsonb list of GalleryBinding dicts ({name, title?, items[]}), each item an
    # editorial record ({media_id, alt, caption?, keywords?, href?, credit?}) that
    # REFERENCES a media-library row — the bytes are never duplicated here. Shape is
    # validated at the API edge (schemas/galleries.GalleryBinding); the column is an
    # opaque jsonb document, the same trust posture as feeds and the html/js/scss
    # buffers. Unlike feeds, the content is FIRST-PARTY (the binding is the content),
    # so there is no fetch endpoint and no SSRF surface (ADR-0021 Decision 4).
    #
    # Dialect-aware exactly like `feeds`: JSONB on Postgres, portable JSON on the
    # SQLite test path; Python `default=list` fills test inserts, the migration sets
    # the Postgres `'[]'::jsonb` server default.
    galleries: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )
    # blocks — the page's Blocks-mode ordered typed stack (BLOCKS-01 / ADR-0023).
    # A jsonb list of PageBlock dicts (Section/Image/Media/Code), each validated at
    # the API edge (schemas/blocks.PageBlock, discriminated union, extra="forbid");
    # the column is an opaque jsonb document, the SAME trust posture as feeds,
    # galleries, and the html/js/scss buffers. Authoritative only when
    # content_mode == 'blocks'; '[]' (and ignored) in Code mode — the router enforces
    # that coherence (ADR-0023 Decision 4). Image/Media blocks REFERENCE the existing
    # pages.galleries / pages.feeds bindings by name (reuse, PP-8); bytes are never
    # duplicated into this tree.
    #
    # Dialect-aware exactly like feeds/galleries: JSONB on Postgres, portable JSON on
    # the SQLite test path; Python `default=list` fills test inserts, the migration
    # sets the Postgres `'[]'::jsonb` server default.
    blocks: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=False,
        default=list,
        server_default=text("'[]'"),
    )
    # content_mode — the Code-vs-Blocks exclusivity discriminator (BLOCKS-01 /
    # ADR-0023 Decision 4). 'code' = the html/js/scss buffers are authoritative;
    # 'blocks' = the ordered blocks[] is authoritative and `html` holds only the
    # system-compiled render cache (not source). NOT NULL, default 'blocks' — Blocks is
    # now the primary authoring surface, so a newly created page starts in Blocks mode
    # (John, 2026-06-26; migration 0015). Existing rows are NOT affected by a default —
    # they keep their stored mode; only inserts that omit this column receive 'blocks'.
    # This Python-side `default` is the operative one: the create path builds `Page(...)`
    # without content_mode, so SQLAlchemy emits THIS value in the INSERT (it overrides
    # the DB server_default). Both are kept in lockstep with migration 0015.
    # The Postgres CHECK constraint `content_mode IN ('code','blocks')` in the
    # migration is the DB-layer backstop (Orly's invariants-in-the-DB standard; CHECK
    # does not round-trip to the SQLite test path — migration-only, same pattern as
    # `status` and `layout`).
    content_mode: Mapped[str] = mapped_column(
        String, nullable=False, default="blocks", server_default="blocks"
    )
    # layout — the page's *template* choice ('pillar' | 'child'). EDITOR-2P
    # Phase-1. This is the rendering template the operator picks; it is FULLY
    # INDEPENDENT of `parent_id` and the one-level hierarchy. There is no
    # constraint or trigger coupling layout to the parent/child structure: a
    # top-level page may use the 'child' template and a child may use 'pillar'.
    # App-validated to the two values via the Pydantic schema; the Postgres
    # CHECK constraint in the migration is the DB-layer backstop (CHECK does not
    # round-trip to the SQLite test path — migration-only, same pattern as
    # `status` above). Existing rows backfill to 'child' in the migration.
    layout: Mapped[str] = mapped_column(
        String, nullable=False, default="child", server_default="child"
    )
    # nav_area — WHICH menu a top-level page belongs to (FOOTERNAV). Purely
    # additive to the existing placement logic: the create/edit "Parent" select
    # already offers 'Pillar' (a top-level header page) and each pillar (a child
    # under it); this column lets that same select also offer 'Footer' and
    # 'Private' WITHOUT touching the pillar/child machinery.
    #   - 'header'  → a header pillar (the pre-existing behaviour; every row
    #                 predating this column backfills here, so nothing changes).
    #   - 'footer'  → a secondary landing page listed in the FOOTER nav, and
    #                 EXCLUDED from the header (privacy, about, …).
    #   - 'private' → published-capable but in NO navigation — a deliberate,
    #                 non-default escape hatch for an unlisted page.
    # Only meaningful for TOP-LEVEL pages (parent_id IS NULL). A child renders
    # under its header parent regardless, so its nav_area is inert (kept 'header'
    # by default). Home is special-cased everywhere and unaffected. App-validated
    # to the three values via the Pydantic schema; the Postgres CHECK
    # `nav_area IN ('header','footer','private')` in migration 0025 is the DB-layer
    # backstop (migration-only, same pattern as status/layout/page_mode).
    nav_area: Mapped[str] = mapped_column(
        String, nullable=False, default="header", server_default="header"
    )
    # page_mode — the fourth, orthogonal page discriminator (ADR-0029). Distinct
    # from `content_mode` (code/blocks authoring surface) and `layout`
    # (pillar/child template): page_mode decides whether the page renders its OWN
    # content ('navigation' — the default, every existing page) or MOUNTS an
    # installed module ('module'). A 'module' page ignores its html/js/scss/blocks
    # buffers at render time but KEEPS them (switching back to 'navigation'
    # restores prior behaviour — never a destructive mode flip, PP-8). NOT NULL,
    # default 'navigation' so every pre-existing row is unaffected on upgrade
    # (backfilled 'navigation' in the migration). The DB CHECK
    # `page_mode IN ('navigation','module')` is the storage backstop (migration-
    # only, same pattern as status/layout/content_mode).
    page_mode: Mapped[str] = mapped_column(
        String, nullable=False, default="navigation", server_default="navigation"
    )
    # module_key — names the installed module a 'module'-mode page mounts (e.g.
    # 'providers'). NULL for 'navigation' pages. The invariant
    # `page_mode='module' ⟺ module_key IS NOT NULL` is enforced BOTH by the
    # Pydantic model-validator (friendly 422 at the API edge) AND by a DB CHECK
    # (Orly's invariants-in-the-DB standard) — defense in depth. The key is
    # validated to name a module actually installed in THIS instance at the API
    # layer (a module the scaffold did not vendor in cannot be mounted); the DB
    # cannot know the installed-module set, so it only enforces the null-coupling.
    module_key: Mapped[str | None] = mapped_column(String, nullable=True)
    # hero — the page's HERO composition (HERO-01), independent of the pillar/child
    # `layout` above. `hero_layout` is the presentation template ('image_hero' |
    # 'text_hero' | 'text_banner' | 'simple_text'); default 'simple_text' = a normal page (canonical
    # title, no hero). `hero_media_id` is the media-library UUID of the hero image
    # (image_hero only; NULL otherwise) — the same media-reference pattern as gallery
    # items (schemas.galleries.GalleryItem.media_id), a pointer, not duplicated bytes.
    # App-validated via the Pydantic schema; the Postgres CHECK on hero_layout is the
    # DB backstop (migration-only, same pattern as `layout`/`status`). Existing rows
    # backfill to 'simple_text'.
    hero_layout: Mapped[str] = mapped_column(
        String, nullable=False, default="simple_text", server_default="simple_text"
    )
    hero_media_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # hero_focal_x / hero_focal_y (D-08) — the author's focal point (0..1 fractions)
    # for the hero image's 4:5 mobile crop; NULL = auto-centre. Only meaningful with an
    # image_hero + hero_media_id. Stored as fractions so the crop is resolution-
    # independent; the media serve path quantizes them into a bounded variant key.
    hero_focal_x: Mapped[float | None] = mapped_column(Float, nullable=True)
    hero_focal_y: Mapped[float | None] = mapped_column(Float, nullable=True)
    # hero_text (HERO-02) — the `text_hero` layout's authored composition: a jsonb
    # object of five optional slots (eyebrow, headline, body, cta, code), validated at
    # the API edge (schemas/hero.HeroText, extra="forbid"); the column is an opaque
    # jsonb document, the SAME trust posture as blocks/galleries/feeds. NULL = no hero
    # copy authored — the honest empty (PQ-21), which is what an all-blank composition
    # prunes to on both sides of the wire.
    #
    # Only meaningful with hero_layout='text_hero'; KEPT when the layout switches away,
    # so switching back reuses the copy (never a destructive mode flip, PP-8 — the same
    # rule hero_media_id follows). A text_hero page's optional BACKGROUND image reuses
    # hero_media_id + hero_focal_* above rather than carrying its own reference.
    #
    # Dialect-aware exactly like feeds/galleries/blocks: JSONB on Postgres, portable
    # JSON on the SQLite test path. Nullable with no server default — absent means
    # absent, and there is no empty-composition sentinel to distinguish from it.
    hero_text: Mapped[dict[str, object] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=True,
    )
    # structured_data (BACKLOG-0149) — the page's OWN schema.org entity (a `Person` for a
    # speaker page; `Event` / `Article` are the named next members), as one opaque jsonb
    # document validated at the API edge (schemas/structured_data, extra="forbid", closed
    # `type` enum, https-only sameAs, media-pointer image). Emitted by core through the one
    # JSON-LD serializer beside `WebPage` — never by author markup. NULL = the page declares
    # nothing of its own, which is every page until an author says otherwise.
    structured_data: Mapped[dict[str, object] | None] = mapped_column(
        JSONB().with_variant(JSON(), "sqlite"),
        nullable=True,
    )
    # card_aspect (BACKLOG-0499) — the crop this page's child cards take when it is a pillar:
    # '4:3' | '4:5' | '1:1' | '16:9', app-validated (schemas/page_cards.py). NULL reads as 4:3,
    # the look every pillar had before the column, so the migration needs no data step.
    card_aspect: Mapped[str | None] = mapped_column(String, nullable=True)
    # thumbnail_media_id (ALBUM-01) — the media-library UUID of this page's card
    # thumbnail: its cover image when the page is shown in a pillar's child card grid
    # (the "album index"). Independent of the hero and of any gallery — the same
    # media-reference pattern (a pointer, not duplicated bytes). NULL = no thumbnail set;
    # the card grid then falls back (thumbnail → hero → first gallery image → …). Served
    # through the SAME `?ar=` crop machinery as the hero mobile crop (routers.media), just
    # a different allowlisted aspect — `ar=4x3` (John, 2026-08-16), not `ar=4x5`. The two
    # diverged when the card's own box widened to 4:3 (app.scss, 2026-08-15) while the
    # hero's mobile crop stayed 4:5; no new crop machinery either way.
    thumbnail_media_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # thumbnail_focal_x / thumbnail_focal_y (ALBUM-01) — the author's focal point (0..1
    # fractions) for the thumbnail's 4:3 crop; NULL = auto-centre. Its OWN focal point,
    # independent of hero_focal_* (the thumbnail may be a different image than the hero).
    # Stored as resolution-independent fractions; the media serve path quantizes them
    # into the same bounded 4:3 crop-variant key.
    thumbnail_focal_x: Mapped[float | None] = mapped_column(Float, nullable=True)
    thumbnail_focal_y: Mapped[float | None] = mapped_column(Float, nullable=True)
    # search_phrase — the page's primary AEO target phrase. EDITOR-2P Phase-1.
    # Stored verbatim with no scoring or analysis logic — just storage. Nullable:
    # NULL means "no target phrase set" (rows pre-dating this column, or pages an
    # operator has not given a phrase).
    search_phrase: Mapped[str | None] = mapped_column(String, nullable=True)
    # meta_description — the page's SEO/AEO description sentence. EDITOR-3P. Rendered
    # into the public head as <meta name="description"> + schema.org `description`
    # (Madi's AEO surface). Stored verbatim; nullable — NULL reads "no description set"
    # (rows pre-dating this column, or a page an operator has not described). Distinct
    # from search_phrase (the target keyword); this is the human-readable sentence.
    meta_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # og_title — BACKLOG-0226. The page's SHARE title: og:title + twitter:title when set,
    # otherwise the page title. Separate because a navigation page's title is also its nav
    # label ("About"), which must stay short, while the card a link unfurls into can say
    # more. `<title>` and the nav label never read it. NULL reads "use the title".
    og_title: Mapped[str | None] = mapped_column(Text, nullable=True)
    # subtitle — the on-page deck: one or two sentences rendered as an <h2> directly under
    # the page's <h1>, in the content column. Nullable; NULL reads "none set" and renders
    # nothing at all, so a page without one is byte-for-byte what it was (PP-8).
    #
    # DELIBERATELY NOT `meta_description`, which already serves two surfaces (the SEO/AEO
    # description AND the child-card summary on the slim list). A third consumer would mean
    # one string doing three jobs, and the sentence that wins a search result is rarely the
    # one that belongs under a product's title. Nor `site_settings.site_subtitle`, which is
    # SITE-level and reserved to the wordmark lockup by its own migration.
    subtitle: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    is_home: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # status — publication state ('draft' | 'published'). This is the visibility
    # gate, NOT a content-versioning model: there is a single copy of the body, so
    # editing a published page changes the live page immediately (status is a flag,
    # not a draft/published snapshot pair). New pages are created 'draft' and are
    # invisible to the public read endpoints until an admin publishes them — the
    # public GET routes filter status='published', while an authenticated admin
    # sees every status (so the editor can list and edit its own drafts). The home
    # row is always 'published' (a draft home = no site root); the router rejects
    # any attempt to draft it. App-validated to the two values; the Postgres CHECK
    # constraint in the migration is the DB-layer backstop (CHECK does not
    # round-trip to the SQLite test path — migration-only, same pattern as the
    # partial indexes above). Existing rows backfill to 'published' in the
    # migration so live pages do not silently go dark on upgrade.
    status: Mapped[str] = mapped_column(
        String, nullable=False, default="draft", server_default="draft"
    )
    # author / last_edited_by — the authorship trail. `author` is the email of the
    # operator who created the page (set once at create, never rewritten);
    # `last_edited_by` is the operator who last saved it (rewritten on every
    # update). Under AUTH-min there is a single operator, so both currently hold
    # the same ADMIN_EMAIL — but capturing them now makes authorship a real
    # primitive that survives the AUTH-full migration to a users-table FK (these
    # become user ids then). Nullable because rows created before this column
    # existed have no recorded author (honest: "unknown / pre-dates authorship
    # tracking"), and the migration cannot know the operator email to backfill.
    author: Mapped[str | None] = mapped_column(String, nullable=True)
    last_edited_by: Mapped[str | None] = mapped_column(String, nullable=True)
    # byline (BACKLOG-0209) — the name a READER sees ("By …", `BlogPosting.author`), set
    # deliberately by an editor. Distinct from `author`, which is the OWNER (the ownership
    # key ADR-0027's author tier and 0216's upload gate check) and is never rewritten.
    # NULL = not set: `routers/pages.py _byline_of` resolves the owner's own name for a
    # client-side author/editor, else the site's `default_byline`, else nothing — never the
    # agency/admin operator's name. Free text, a display name only; never an email.
    byline: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        server_default=func.now(),
    )
    # `onupdate=func.now()` is the SQLAlchemy-level mirror of the Postgres
    # trigger declared in the migration. It fires when the ORM emits an
    # UPDATE; the trigger fires on any UPDATE including direct SQL. For the
    # router (which goes through the ORM) the two converge; for ad-hoc DBA
    # updates only the trigger covers them. Defense in depth.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )
    # published_at — the first-class publish timestamp (BLOG-06). Deliberately
    # UNLIKE updated_at: nullable, NO server_default, and NOT trigger-/onupdate-
    # managed. It is set once, in application code, on the first draft→published
    # transition (routers/pages.py) — and is editor-settable (explicit backdating
    # for the DropInBlog migration and editorial control). A later content edit
    # must NOT re-date it (that is exactly the bug this column replaces: the blog
    # feed used to fake published_at from updated_at, re-sorting on every save).
    # NULL means "never published" (a draft). The creating migration backfills
    # existing published rows to their created_at; drafts stay NULL. Feeds/index/RSS
    # order by this column (fallback created_at, never updated_at).
    published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    # first_published_at — BACKLOG-0259. The server's record that this page has been public
    # at least once, and when. Written ONCE, by the publish transition in routers/pages.py,
    # and never by anything an operator sends: it is not on any request schema. It exists
    # because `published_at` above is editor-settable (BLOG-06 AC-06.04), so "is it null?"
    # answered "has this ever been public?" wrongly both ways — a backdated draft looked
    # already-public (and kept its placeholder address), and a cleared date made a public
    # page look new (and its address moved with no 301). 0253's slug derivation reads this.
    # NULL = never published through the write path. Migration 0058 backfills it
    # conservatively; an export carries it, and an older export's rows get the same rule.
    first_published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    # Partial unique index `pages_one_home_idx` — enforces "at most one row has
    # is_home=true" at the database layer (Orly's standard: invariants in the
    # database, not just the application). The migration creates it explicitly
    # because Alembic does not autogenerate partial indexes on its own. The
    # index is NOT declared on the ORM model because:
    #   - SQLAlchemy renders `postgresql_where` only on the Postgres dialect.
    #     On SQLite (the test path), the `WHERE is_home IS TRUE` clause would
    #     be silently dropped, leaving a *full* unique index on `is_home` —
    #     which would also reject every second `is_home=false` row, breaking
    #     the entire test surface.
    #   - The migration is the canonical source of DDL; declaring the index
    #     in two places risks the two declarations drifting.
    # The migration creates the partial index with the correct WHERE clause;
    # the test suite verifies its presence by static text check on the
    # migration file (test_migration_creates_pages_with_postgres_specifics)
    # and the application-level invariant (the create route hard-codes
    # is_home=false; only the migration's seed has is_home=true).

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<Page id={self.id} slug={self.slug!r} is_home={self.is_home}>"
