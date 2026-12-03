"""Tests for S2-CMS-01 — Page model + CRUD API.

Covers all twelve ACs (AC-CMS01.01 through AC-CMS01.12). Test names map
1:1 to the AC text per the test strategy at
`docs/testing/sprint-2-test-strategy.md`.

Two tests are STRUCTURAL rather than integration:

  - AC-CMS01.01 (table schema) — asserted against `Base.metadata` because
    the SQLite test DB doesn't run the Postgres migration. The migration
    file is reviewed for the additional Postgres-specific bits (trigger,
    `gen_random_uuid()`, partial unique index `postgresql_where`).
  - AC-CMS01.02 (only-one-home invariant) — asserted as the partial unique
    index appearing in `Base.metadata` AND a per-row INSERT-second-home
    test that uses the application-level invariant on SQLite (where the
    `postgresql_where` clause is silently ignored). The Postgres-only
    enforcement is tested via the migration file's static content.

This deviation is documented in the commit message and in conftest.py
(see "Test DB is SQLite" preamble).
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import _DEFAULT_MESSAGES
from core.pages import RESERVED_SLUGS
from models import Base, Page


def _envelope(code: str) -> dict[str, object]:
    """Canonical error envelope for a given code — keeps tests in lock-step with the registry."""
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


# ---- AC-CMS01.01 — Table schema --------------------------------------------


def test_pages_table_schema() -> None:
    """AC-CMS01.01 — pages table has the columns + types the AC enumerates.

    Asserted against Base.metadata so the assertion is dialect-agnostic.
    Production columns include the Postgres-specific server defaults
    (gen_random_uuid, now()); those are tested by reading the migration
    file directly — see test_migration_creates_pages_with_postgres_specifics.
    """
    table = Base.metadata.tables["pages"]
    cols = {c.name: c for c in table.columns}

    expected = {
        "id",
        "slug",
        "title",
        "html",
        "js",
        "scss",
        "sort_order",
        "is_home",
        "created_at",
        "updated_at",
        # published_at — first-class publish timestamp (BLOG-06). Nullable timestamptz
        # (NULL = never published / a draft), NOT trigger-managed, so it is excluded
        # from the NOT-NULL loop below.
        "published_at",
        # first_published_at — BACKLOG-0259: the server's own record of the first publish.
        # Nullable (NULL = never public), never on a request schema; excluded below.
        "first_published_at",
        # parent_id — the one-level hierarchy column (UPM-01 / ADR-0010). Nullable
        # (NULL = top-level page), so it is excluded from the NOT-NULL loop below.
        "parent_id",
        # status — publication state (ADR-0010 follow-up). NOT NULL DEFAULT 'draft'.
        "status",
        # author / last_edited_by — authorship trail. Nullable (rows pre-dating the
        # column have no recorded operator), so excluded from the NOT-NULL loop.
        "author",
        "last_edited_by",
        # byline — the reader-facing name, separate from the owner (BACKLOG-0209). Nullable.
        "byline",
        # card_aspect — a pillar's child-card crop (BACKLOG-0499). Nullable; null reads as 4:3.
        "card_aspect",
        # feeds — RSS/feed bindings (Plan 1). jsonb list, NOT NULL DEFAULT '[]'.
        "feeds",
        # galleries — photo-gallery bindings (GALLERY-01 / ADR-0021). jsonb list,
        # NOT NULL DEFAULT '[]' (mirrors feeds). Covered by the NOT-NULL loop below.
        "galleries",
        # blocks — Blocks-mode typed stack (BLOCKS-01 / ADR-0023). jsonb list, NOT
        # NULL DEFAULT '[]' (mirrors galleries/feeds). Covered by the NOT-NULL loop.
        "blocks",
        # content_mode — Code-vs-Blocks discriminator (BLOCKS-01 / ADR-0023). text
        # NOT NULL DEFAULT 'code', 'code' | 'blocks'. Covered by the NOT-NULL loop.
        "content_mode",
        # layout — page template choice (EDITOR-2P). text NOT NULL DEFAULT 'child',
        # 'pillar' | 'child'. Independent of parent_id. Covered by the NOT-NULL loop.
        "layout",
        # nav_area — footer-nav placement (FOOTERNAV). text NOT NULL DEFAULT 'header',
        # 'header' | 'footer' | 'private'. Only meaningful for top-level pages;
        # covered by the NOT-NULL loop below.
        "nav_area",
        # search_phrase — primary AEO target phrase (EDITOR-2P). Nullable text
        # (NULL = no phrase set), so excluded from the NOT-NULL loop below.
        # hero composition (HERO-01). hero_layout text NOT NULL DEFAULT 'simple_text'
        # (covered by the NOT-NULL loop); hero_media_id nullable text (excluded below).
        # hero_focal_x / hero_focal_y — nullable float focal point (D-08), excluded below.
        "hero_layout",
        "hero_media_id",
        "hero_focal_x",
        "hero_focal_y",
        # hero_text — the Hero Text composition (HERO-02). Nullable jsonb object, so
        # excluded from the NOT-NULL loop below. Unlike blocks/galleries/feeds it has NO
        # '[]'-style default: NULL means "no hero copy authored", and an empty object
        # would be indistinguishable from an authored-but-blank hero (PQ-21).
        "hero_text",
        # structured_data (BACKLOG-0149) — the page's own schema.org entity. Nullable
        # jsonb, same shape and posture as hero_text; excluded from the NOT-NULL loop.
        "structured_data",
        # thumbnail (ALBUM-01) — the child "cover" for a pillar's card grid. All three
        # nullable (NULL = no thumbnail set; the card grid falls back to hero → first
        # gallery image → …), so excluded from the NOT-NULL loop below.
        "thumbnail_media_id",
        "thumbnail_focal_x",
        "thumbnail_focal_y",
        "search_phrase",
        # page_mode / module_key — the page-mode discriminator (MOD-01 / ADR-0029).
        # page_mode TEXT NOT NULL DEFAULT 'navigation' (covered by the NOT-NULL loop);
        # module_key nullable text (NULL for navigation pages, excluded below).
        "page_mode",
        "module_key",
        # meta_description — SEO/AEO description (EDITOR-3P). Nullable text
        # (NULL = no description set), so excluded from the NOT-NULL loop below.
        "meta_description",
        "og_title",
        # subtitle — the on-page deck under the h1. Nullable text (NULL = none set, and
        # the page renders exactly as it did before), so excluded below too.
        "subtitle",
    }
    assert set(cols.keys()) == expected

    # Nullability — every column NOT NULL per the AC, except the nullable
    # parent_id, the nullable authorship-trail columns, the nullable search_phrase
    # (EDITOR-2P — NULL means no AEO target phrase set), the nullable module_key
    # (NULL for navigation pages), and the nullable meta_description.
    for col_name in expected - {
        "parent_id",
        "author",
        "last_edited_by",
        "byline",
        "card_aspect",
        "search_phrase",
        "hero_media_id",
        "hero_focal_x",
        "hero_focal_y",
        "hero_text",
        "structured_data",
        "thumbnail_media_id",
        "thumbnail_focal_x",
        "thumbnail_focal_y",
        "module_key",
        "meta_description",
        "og_title",
        "subtitle",
        "published_at",
        "first_published_at",
    }:
        assert not cols[col_name].nullable, f"{col_name} should be NOT NULL"

    # Slug is deliberately NOT globally unique at the model level (UPM-01 /
    # ADR-0010 — Pete's review): a global-unique index on the SQLite test path
    # would behave differently from production, where uniqueness is composite
    # and partial (unique among top-level pages; unique among siblings under a
    # parent). Those two partial unique indexes live in the migration (they use
    # `postgresql_where`, which does not round-trip to SQLite) and are verified
    # by static migration-text inspection (AC-UPM01.10, Jen); app-layer scoped
    # uniqueness is exercised by the create/reparent behavioral tests.
    assert cols["slug"].unique is not True
    assert not any(
        "slug" in getattr(c, "columns", ()) and c.name and "unique" in repr(c).lower()
        for c in table.constraints
    )


# ---- AC-CMS01.02 — Only-one-home invariant + seeded home -------------------


def test_partial_unique_home_index_declared_in_migration() -> None:
    """AC-CMS01.02 — the partial unique index lives in the migration file.

    We do NOT declare it on the ORM model — see models/pages.py for why
    (SQLAlchemy would silently drop `postgresql_where` on SQLite and turn
    it into a full unique index, which would reject every second
    is_home=false row). The migration is the single source of truth for
    this DDL; static text inspection of the migration is the right check
    for this AC.
    """
    import pathlib

    migration_path = (
        pathlib.Path(__file__).parent.parent
        / "migrations"
        / "versions"
        / "20260505_0001_create_pages.py"
    )
    src = migration_path.read_text(encoding="utf-8")
    assert "pages_one_home_idx" in src
    # The WHERE clause makes it partial — without it SQLite/Postgres alike
    # would reject any second is_home=false row.
    assert "is_home IS TRUE" in src
    assert "postgresql_where" in src


@pytest.mark.asyncio
async def test_seed_home_present_after_fixture(seed_home: Page, db_session: AsyncSession) -> None:
    """AC-CMS01.02 — the home row exists after setup.

    Migration seeds it on Postgres; conftest's seed_home fixture seeds it
    on the SQLite test DB using the same default values the migration
    would have used.
    """
    result = await db_session.execute(select(Page).where(Page.slug == "home"))
    home = result.scalar_one()
    assert home.is_home is True
    assert home.slug == "home"
    # Home's title is its OWN page title ("Home"), decoupled from SITE_NAME — the
    # canonical .tlr-page-title-display heading is the one title, no body <h1>
    # (title-canon, John 2026-06-26).
    assert home.title == "Home"
    # Body fields populated with placeholder content (per AC-CMS01.02 note).
    assert "This is the seeded home page" in home.html


# ---- AC-CMS01.03 — GET /api/pages (public, list, ordered, no body fields) --


@pytest.mark.asyncio
async def test_list_pages_is_public_no_auth_required(
    anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with anon_client as client:
        resp = await client.get("/api/pages")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_list_pages_orders_home_first_then_sort_order(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    """Home first, then sort_order ASC, created_at ASC tiebreaker."""
    # Add two non-home rows out of order.
    db_session.add_all([
        Page(slug="b", title="B", sort_order=2, is_home=False, status="published"),
        Page(slug="a", title="A", sort_order=1, is_home=False, status="published"),
    ])
    await db_session.commit()

    async with anon_client as client:
        resp = await client.get("/api/pages")
    assert resp.status_code == 200
    slugs = [p["slug"] for p in resp.json()]
    assert slugs == ["home", "a", "b"], f"unexpected order: {slugs}"


@pytest.mark.asyncio
async def test_list_pages_omits_body_fields(
    anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with anon_client as client:
        resp = await client.get("/api/pages")
    assert resp.status_code == 200
    items = resp.json()
    assert items, "expected at least the home row"
    for item in items:
        # Metadata fields present.
        for required in (
            "id",
            "slug",
            "title",
            "sort_order",
            "is_home",
            "created_at",
            "updated_at",
        ):
            assert required in item, f"missing {required} in list item"
        # Body fields absent — keeps the menu payload tight (BP-3).
        assert "html" not in item
        assert "js" not in item
        assert "scss" not in item


# ---- AC-CMS01.04 — GET /api/pages/{slug} -----------------------------------


@pytest.mark.asyncio
async def test_get_page_by_slug_public_returns_full_record(
    anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with anon_client as client:
        resp = await client.get("/api/pages/home")
    assert resp.status_code == 200
    body = resp.json()
    assert body["slug"] == "home"
    assert body["is_home"] is True
    # Body fields present in detail response.
    assert "html" in body
    assert "js" in body
    assert "scss" in body


@pytest.mark.asyncio
async def test_get_page_404_with_not_found_code(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/pages/no-such-slug")
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


# ---- AC-CMS01.05 — POST /api/pages -----------------------------------------


@pytest.mark.asyncio
async def test_create_requires_admin_auth(anon_client: httpx.AsyncClient) -> None:
    """AC-CMS01.09 boundary case: unauth POST → 401 with AUTH-min's shape."""
    async with anon_client as client:
        resp = await client.post("/api/pages", json={"slug": "about", "title": "About"})
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


@pytest.mark.asyncio
async def test_create_happy_path_returns_201_with_full_record(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "html": "<p>About</p>"},
        )
    assert resp.status_code == 201
    body = resp.json()
    assert body["slug"] == "about"
    assert body["title"] == "About"
    assert body["html"] == "<p>About</p>"
    assert body["is_home"] is False
    # Body buffers default to empty when not provided.
    assert body["js"] == ""
    assert body["scss"] == ""


@pytest.mark.asyncio
async def test_create_omitting_layout_defaults_to_child(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """`layout` is optional on the wire (EDITOR-2P). Omitting it lets the
    DB/ORM default fill 'child' — the create path must NOT force a NULL."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "about", "title": "About"})
    assert resp.status_code == 201
    assert resp.json()["layout"] == "child"


@pytest.mark.asyncio
async def test_create_with_explicit_layout_persists_it(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """An explicit `layout: 'pillar'` on create is persisted verbatim."""
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "layout": "pillar"},
        )
    assert resp.status_code == 201
    assert resp.json()["layout"] == "pillar"


@pytest.mark.asyncio
async def test_create_with_bogus_layout_422(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """An out-of-enum `layout` is rejected by the schema before any DB hit."""
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "layout": "bogus"},
        )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_update_omitting_layout_leaves_it_unchanged(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A PUT that omits `layout` (the common Save round-trip) must not
    rewrite it — `model_fields_set` gating keeps the partial-update contract."""
    async with admin_client as client:
        created = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "layout": "pillar"},
        )
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": ""},
        )
    assert resp.status_code == 200
    assert resp.json()["layout"] == "pillar"


@pytest.mark.asyncio
async def test_update_with_explicit_layout_persists_it(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """An explicit `layout` in a PUT body is applied (partial-update opt-in)."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "layout": "pillar",
            },
        )
    assert resp.status_code == 200
    assert resp.json()["layout"] == "pillar"


@pytest.mark.asyncio
async def test_meta_description_round_trips(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A page's meta_description persists on PUT and is echoed on read (EDITOR-3P)."""
    desc = "Bespoke small-business websites, hand-built and fast."
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        put = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": "", "meta_description": desc},
        )
        assert put.status_code == 200
        assert put.json()["meta_description"] == desc
        got = await client.get("/api/pages/about?preview=1")  # draft read → preview (D-03)
    assert got.json()["meta_description"] == desc


@pytest.mark.asyncio
async def test_hero_focal_round_trips_and_clears(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The hero focal point (D-08) persists on PUT, is echoed on read, and an explicit
    null reverts to auto-centre."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        put = await client.put(
            "/api/pages/about",
            json={
                "title": "About", "html": "", "js": "", "scss": "",
                "hero_focal_x": 0.3, "hero_focal_y": 0.7,
            },
        )
        assert put.status_code == 200
        body = put.json()
        assert (body["hero_focal_x"], body["hero_focal_y"]) == (0.3, 0.7)
        got = await client.get("/api/pages/about?preview=1")  # draft read → preview (D-03)
        assert (got.json()["hero_focal_x"], got.json()["hero_focal_y"]) == (0.3, 0.7)
        # Explicit null reverts to auto-centre.
        cleared = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": "", "hero_focal_x": None},
        )
    assert cleared.json()["hero_focal_x"] is None


@pytest.mark.asyncio
async def test_hero_focal_out_of_range_rejected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A focal fraction outside 0..1 is a 422 (bounded at the edge)."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": "", "hero_focal_x": 1.5},
        )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_media_id_css_breakout_rejected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A non-UUID media id is a 422 (ALBUM-01 / Orly M-2 — MEDIA_ID_REGEX).

    hero_media_id / thumbnail_media_id are interpolated into an image URL that the
    hero render path writes UNENCODED into an inline-style CSS `url("…")`. Without
    a shape constraint an author-tier writer could store a `");background:url(…` CSS
    break-out (stored CSS injection). The UUID-shape edge constraint makes that
    impossible by construction — this test is the lock proving the control rejects it.
    """
    breakout = '1");background:url(https://attacker.test/beacon'
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        # create path
        r_create = await client.post(
            "/api/pages", json={"slug": "evil", "title": "X", "hero_media_id": breakout}
        )
        # update path, both fields
        r_hero = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": "", "hero_media_id": breakout},
        )
        r_thumb = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "thumbnail_media_id": breakout,
            },
        )
        # a real UUID is still accepted (the lock is shape, not a blanket ban)
        r_ok = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "thumbnail_media_id": "3cdd055a-1400-4574-91ba-38fcae0b1d5e",
            },
        )
    assert r_create.status_code == 422
    assert r_hero.status_code == 422
    assert r_thumb.status_code == 422
    assert r_ok.status_code == 200


@pytest.mark.asyncio
async def test_pillar_children_carry_resolved_card_flat_list_does_not(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """ALBUM-02 wiring: a pillar's children[] carry the resolved card cover; the
    flat /api/pages list leaves card_* None (the cover is resolved only where the
    grid needs it, so the flat list pays nothing)."""
    cover = "aaaaaaaa-1400-4574-91ba-38fcae0b1d5e"
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "work", "title": "Work"})
        await client.post(
            "/api/pages",
            json={"slug": "album-1", "title": "Album 1", "parent_slug": "work",
                  "thumbnail_media_id": cover},
        )
        pillar = (await client.get("/api/pages/work?preview=1")).json()  # draft → preview (D-03)
        flat = (await client.get("/api/pages")).json()

    child = next(c for c in pillar["children"] if c["slug"] == "album-1")
    assert child["card_media_id"] == cover  # resolved cover rides the child
    assert child["thumbnail_media_id"] == cover  # authored value present too
    flat_child = next(p for p in flat if p["slug"] == "album-1")
    assert flat_child["card_media_id"] is None  # flat list resolves no cover


@pytest.mark.asyncio
async def test_page_read_carries_its_own_resolved_card(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A page's OWN read resolves card_media_id through the same fallback chain the
    card grid uses (v0.9.83): a page with a gallery and no authored thumbnail still
    reports a cover — the ecom cart line reads it from the product page, so the
    picture no longer depends on which surface added the item."""
    gallery_cover = "bbbbbbbb-1400-4574-91ba-38fcae0b1d5e"
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "shop", "title": "Shop"})
        r = await client.post(
            "/api/pages",
            json={
                "slug": "man",
                "title": "Man",
                "parent_slug": "shop",
                "galleries": [
                    {"name": "product", "items": [{"media_id": gallery_cover, "alt": "Bottle"}]}
                ],
            },
        )
        assert r.status_code == 201, r.text
        got = await client.get("/api/pages/shop/man?preview=1")  # child path (UPM-03)
        assert got.status_code == 200, got.text
        read = got.json()

    assert read["thumbnail_media_id"] is None  # nothing authored
    assert read["card_media_id"] == gallery_cover  # resolved from the gallery
    assert read["card_focal_x"] is None  # a gallery cover auto-centres


@pytest.mark.asyncio
async def test_meta_description_over_max_rejected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """meta_description over the 320-char cap is a 422 (bounded at the edge)."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "meta_description": "x" * 321,
            },
        )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_assigns_sort_order_max_plus_one(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    """First non-home page → sort_order=0; second → sort_order=1; etc."""
    db_session.add(Page(slug="first", title="First", sort_order=5, is_home=False))
    await db_session.commit()

    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "second", "title": "Second"})
    assert resp.status_code == 201
    assert resp.json()["sort_order"] == 6  # max(5) + 1


@pytest.mark.asyncio
async def test_create_first_non_home_assigns_sort_order_zero(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """When no non-home rows exist, the first POST sets sort_order=0."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "first", "title": "First"})
    assert resp.status_code == 201
    assert resp.json()["sort_order"] == 0


@pytest.mark.asyncio
async def test_create_rejects_invalid_slug_shape(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """`Capital-Slug` violates ^[a-z0-9][a-z0-9-]*$ → 422."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "Capital-Slug", "title": "X"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_rejects_leading_hyphen(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "-leading-hyphen", "title": "X"})
    assert resp.status_code == 422


@pytest.mark.parametrize("reserved", sorted(RESERVED_SLUGS))
@pytest.mark.asyncio
async def test_create_rejects_reserved_slug(
    reserved: str,
    admin_client: httpx.AsyncClient,
    seed_home: Page,
) -> None:
    """Every entry in RESERVED_SLUGS rejected by the schema validator."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": reserved, "title": "X"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_rejects_duplicate_slug(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        first = await client.post("/api/pages", json={"slug": "about", "title": "About"})
        assert first.status_code == 201
        second = await client.post("/api/pages", json={"slug": "about", "title": "About 2"})
    assert second.status_code == 422
    assert second.json() == _envelope("VALIDATION_ERROR")


@pytest.mark.asyncio
async def test_create_ignores_is_home_in_body(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """Even if a client sends is_home=true, the new row is is_home=false."""
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "about", "title": "About", "is_home": True},
        )
    assert resp.status_code == 201
    assert resp.json()["is_home"] is False


# ---- AC-CMS01.06 — PUT /api/pages/{slug} -----------------------------------


@pytest.mark.asyncio
async def test_update_requires_admin_auth(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.put(
            "/api/pages/about",
            json={"title": "About", "html": "", "js": "", "scss": ""},
        )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_update_happy_path_returns_updated_record(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about",
            json={
                "title": "About v2",
                "html": "<p>updated</p>",
                "js": "console.log('hi')",
                "scss": "h1{color:red}",
                # Pin Code mode: migration 0015 flipped the new-page default to
                # 'blocks', where a non-empty html-as-source 422s (AC-7). This test
                # is about the html buffer round-trip, which lives on the Code surface.
                "content_mode": "code",
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["title"] == "About v2"
    assert body["html"] == "<p>updated</p>"
    assert body["js"] == "console.log('hi')"
    assert body["scss"] == "h1{color:red}"
    # Slug is in the URL, not the body, and is unchanged.
    assert body["slug"] == "about"


@pytest.mark.asyncio
async def test_update_404_for_unknown_slug(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/no-such",
            json={"title": "X", "html": "", "js": "", "scss": ""},
        )
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


@pytest.mark.asyncio
async def test_update_silently_ignores_slug_and_is_home_in_body(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-CMS01.06 — slug and is_home in body are ignored (Pete's call: silent ignore)."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.put(
            "/api/pages/about",
            json={
                "title": "About",
                "html": "",
                "js": "",
                "scss": "",
                "slug": "renamed",   # ignored — slug is immutable
                "is_home": True,     # ignored — is_home is immutable
            },
        )
    assert resp.status_code == 200
    assert resp.json()["slug"] == "about"
    assert resp.json()["is_home"] is False


@pytest.mark.asyncio
async def test_update_works_on_home_row(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The home row CAN be updated — protection is on DELETE only (AC-CMS01.07)."""
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/home",
            # Pin Code mode (see test_update_happy_path) — this asserts the html buffer
            # round-trips and is_home is preserved, both on the Code surface.
            json={
                "title": "New Home",
                "html": "<h1>New</h1>",
                "js": "",
                "scss": "",
                "content_mode": "code",
            },
        )
    assert resp.status_code == 200
    assert resp.json()["title"] == "New Home"
    # is_home invariant preserved.
    assert resp.json()["is_home"] is True


# ---- AC-CMS01.07 — DELETE /api/pages/{slug} --------------------------------


@pytest.mark.asyncio
async def test_delete_requires_admin_auth(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.delete("/api/pages/about")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_delete_happy_path_returns_204(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        resp = await client.delete("/api/pages/about")
    assert resp.status_code == 204


@pytest.mark.asyncio
async def test_delete_home_returns_409_home_protected(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.delete("/api/pages/home")
    assert resp.status_code == 409
    assert resp.json() == _envelope("HOME_PAGE_PROTECTED")


@pytest.mark.asyncio
async def test_delete_404_for_unknown_slug(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.delete("/api/pages/no-such")
    assert resp.status_code == 404
    assert resp.json() == _envelope("NOT_FOUND")


# ---- AC-CMS01.08 — PUT /api/pages/order ------------------------------------


@pytest.mark.asyncio
async def test_reorder_requires_admin_auth(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["a", "b"]})
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_reorder_happy_path_renumbers_sort_order(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    db_session.add_all([
        Page(slug="a", title="A", sort_order=99, is_home=False),
        Page(slug="b", title="B", sort_order=99, is_home=False),
        Page(slug="c", title="C", sort_order=99, is_home=False),
    ])
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["c", "a", "b"]})
    assert resp.status_code == 200
    slugs = [p["slug"] for p in resp.json()]
    # Home implicit-first regardless of body content.
    assert slugs == ["home", "c", "a", "b"]


@pytest.mark.asyncio
async def test_reorder_rejects_unknown_slug(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    db_session.add(Page(slug="a", title="A", sort_order=0, is_home=False))
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["a", "ghost"]})
    assert resp.status_code == 422
    assert resp.json() == _envelope("VALIDATION_ERROR")


@pytest.mark.asyncio
async def test_reorder_rejects_home_in_body(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-CMS01.08 — the home slug cannot appear in the order body."""
    async with admin_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["home"]})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_reorder_rejects_duplicates(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    db_session.add(Page(slug="a", title="A", sort_order=0, is_home=False))
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["a", "a"]})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_reorder_response_shape_matches_list(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
) -> None:
    """AC-CMS01.08 — response is the same shape as GET /api/pages."""
    db_session.add(Page(slug="a", title="A", sort_order=0, is_home=False))
    await db_session.commit()

    async with admin_client as client:
        resp = await client.put("/api/pages/order", json={"order": ["a"]})
    assert resp.status_code == 200
    items = resp.json()
    assert items, "expected at least one row in response"
    # Same fields as PageListItem — no body fields.
    for item in items:
        assert "html" not in item
        assert "id" in item
        assert "slug" in item


# ---- AC-CMS01.09 — All write endpoints require admin -----------------------


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("POST", "/api/pages", {"slug": "x", "title": "X"}),
        ("PUT", "/api/pages/home", {"title": "X", "html": "", "js": "", "scss": ""}),
        ("DELETE", "/api/pages/home", None),
        ("PUT", "/api/pages/order", {"order": ["x"]}),
    ],
)
@pytest.mark.asyncio
async def test_write_endpoints_401_unauth_with_authmin_shape(
    method: str, path: str, body: dict[str, object] | None,
    anon_client: httpx.AsyncClient,
) -> None:
    """Unauth → 401 with the same body shape as AUTH-min's UNAUTHENTICATED."""
    async with anon_client as client:
        if body is None:
            resp = await client.request(method, path)
        else:
            resp = await client.request(method, path, json=body)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


# ---- AC-CMS01.10 — OpenAPI matches schemas ---------------------------------


def test_openapi_documents_pages_surface() -> None:
    """The generated OpenAPI doc must include every /api/pages* endpoint."""
    from main import app as _app

    spec = _app.openapi()
    paths = spec["paths"]

    assert "/api/pages" in paths, "list/create endpoint missing from OpenAPI"
    assert "get" in paths["/api/pages"]
    assert "post" in paths["/api/pages"]

    assert "/api/pages/{slug}" in paths
    detail = paths["/api/pages/{slug}"]
    assert "get" in detail
    assert "put" in detail
    assert "delete" in detail

    assert "/api/pages/order" in paths
    assert "put" in paths["/api/pages/order"]


def test_openapi_response_shapes_referenced() -> None:
    """Every response model in the AC list is exposed via $ref in the spec.

    DOD-2: OpenAPI matches implementation. We assert the schemas are present
    by name; deeper shape verification belongs to a contract-test pass that
    Cesar wires into CI.
    """
    from main import app as _app

    spec = _app.openapi()
    schema_names = set(spec["components"]["schemas"].keys())
    # PageBase is a base; routers expose Create/Update/Read/ListItem/OrderUpdate.
    for name in ("PageCreate", "PageUpdate", "PageRead", "PageListItem", "PageOrderUpdate"):
        assert name in schema_names, f"{name} missing from OpenAPI components"


# ---- AC-CMS01.12 — No raw SQL in router ------------------------------------


def test_no_raw_sql_in_pages_router() -> None:
    """Static check — no raw SQL strings in routers/pages.py or the parts it is split into.

    We grep for the patterns that would indicate raw SQL: `text(`, `execute("SELECT`,
    direct strings starting with SELECT/INSERT/UPDATE/DELETE. This is a
    cheap structural assertion; not a substitute for code review (DOD-3).

    BACKLOG-0233 moved the router's helpers into `routers/_pages/`, so the check reads every
    file there too, and asserts it read the code it polices: a check that only opened the
    ~800-line route file would pass while `_apply_update` wrote raw SQL next door.
    """
    import pathlib
    import re

    routers_dir = pathlib.Path(__file__).parent.parent / "routers"
    paths = [routers_dir / "pages.py", *sorted((routers_dir / "_pages").glob("*.py"))]
    source = "\n".join(p.read_text(encoding="utf-8") for p in paths)
    for policed in (
        "async def create_page(",
        "async def _apply_update(",
        "async def _rename_and_cascade(",
        "async def _to_read(",
        "def resolve_card_image(",
        "async def _pillar_count(",
    ):
        assert policed in source, f"the raw-SQL check no longer reads {policed!r}"

    # `text(` would indicate sqlalchemy.text — raw SQL builder.
    #
    # Matched as a whole IDENTIFIER, not as a substring: a bare `text(` is caught, and so
    # is any qualified form (`sa.text(`, `sqlalchemy.text(`) because `.` is not a word
    # character — but an identifier that merely ENDS in text, like `prune_hero_text(`, is
    # not. The old substring check failed on exactly that (HERO-02), and would fail again
    # on any future `alt_text(`/`rich_text(` helper. Fix the check, not the caller's name:
    # a guard that forbids a naming pattern instead of the thing it means to forbid
    # teaches people to route around it.
    raw_sql_call = re.compile(r"(?<![A-Za-z0-9_])text\s*\(")
    assert not raw_sql_call.search(source), (
        "routers/pages.py uses sqlalchemy.text — raw SQL forbidden"
    )

    # Direct execute("SELECT/INSERT/...") patterns.
    forbidden = ('execute("SELECT', 'execute("INSERT', 'execute("UPDATE', 'execute("DELETE')
    for pat in forbidden:
        assert pat not in source, f"routers/pages.py contains {pat!r} — raw SQL forbidden"


# ---- AC-CMS01.02 (application-level invariant) -----------------------------
#
# DB-level enforcement of "exactly one is_home=true row" is the Postgres
# partial unique index. The test_migration_creates_pages_with_postgres_specifics
# test verifies the migration creates it. Here we verify the matching
# application-level invariant: the POST /api/pages route hard-codes
# is_home=false, so a client cannot create a second home through the API
# even if the DB-level constraint were absent.


@pytest.mark.asyncio
async def test_create_cannot_create_a_second_home_via_api(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """AC-CMS01.05 — `is_home` is ignored on POST; route hard-codes false.

    Application-level half of the only-one-home invariant. The DB-level
    half (the partial unique index) is verified by reading the migration
    file (test_migration_creates_pages_with_postgres_specifics).
    """
    async with admin_client as client:
        resp = await client.post(
            "/api/pages",
            json={"slug": "fakehome", "title": "Fake", "is_home": True},
        )
    assert resp.status_code == 201
    assert resp.json()["is_home"] is False


# ---- Migration file static checks (Postgres-specific bits) -----------------


def test_migration_creates_pages_with_postgres_specifics() -> None:
    """The migration file contains the Postgres-specific DDL the AC requires.

    The SQLite test path doesn't run the migration, so we verify the
    Postgres-specific elements (gen_random_uuid, partial unique index,
    BEFORE-UPDATE trigger, seed home INSERT) are in the migration file
    by static text inspection. Imperfect but cheap; full e2e migration
    coverage requires a Postgres instance the project doesn't provision
    in Phase 1.
    """
    import pathlib

    migration_path = (
        pathlib.Path(__file__).parent.parent
        / "migrations"
        / "versions"
        / "20260505_0001_create_pages.py"
    )
    src = migration_path.read_text(encoding="utf-8")

    # Postgres extension for gen_random_uuid().
    assert "CREATE EXTENSION IF NOT EXISTS pgcrypto" in src
    # Server default for id.
    assert "gen_random_uuid()" in src
    # Partial unique index.
    assert "pages_one_home_idx" in src
    assert "postgresql_where" in src
    # BEFORE-UPDATE trigger.
    assert "BEFORE UPDATE ON pages" in src
    assert "pages_set_updated_at" in src
    # Seed home row.
    assert "INSERT INTO pages" in src
    assert "'home'" in src
    # Reversibility (DOD-1) — downgrade defined.
    assert "def downgrade()" in src
    assert "DROP TABLE" in src.upper() or "drop_table" in src


# BACKLOG-0260 AC-5 / BACKLOG-0255 — create-then-PUT, exactly as the e2e provisioning helper does
# it (templates/frontend-react/e2e/hero-text.spec.ts `putPage`). On SQLAlchemy 2.1.1 + asyncpg a
# cold Tier 3 saw POST 201 then PUT 404 on the same slug; nothing in pytest made both calls in
# one test, so no backend ever saw the sequence. Run it on Postgres (TAILOR_TEST_DATABASE_URL).
@pytest.mark.asyncio
async def test_create_then_put_the_same_slug_publishes_it(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    body = {
        "title": "Provisioned",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": [
            {
                "type": "section",
                "headline": {"type": "h2", "inlines": [{"text": "Below the hero"}]},
                "content": [{"type": "p", "inlines": [{"text": "Body content."}]}],
            }
        ],
        "nav_area": "private",
        "status": "published",
    }
    async with admin_client as client:
        assert (await client.get("/api/pages/provisioned?preview=1")).status_code == 404
        created = await client.post("/api/pages", json={"slug": "provisioned", **body})
        assert created.status_code == 201, created.text
        put = await client.put("/api/pages/provisioned", json=body)
        assert put.status_code == 200, put.text
        public = await client.get("/api/pages/provisioned")
    assert public.status_code == 200, public.text
    assert public.json()["status"] == "published"
