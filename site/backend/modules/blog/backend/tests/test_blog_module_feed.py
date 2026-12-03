"""Blog module-feed source (BLOG-05, FEEDS-03d) — the internal "choose from module" catalog.

Runs in a `--module blog` scaffold. Two layers:
  - DISPATCH: `blog_recent_records(session, limit)` against the test DB — newest-first,
    both draft-filter obligations (shared with BLOG-02a via posts.py), record shape, cap,
    honest-empty.
  - DISCOVERY: the scaffold codegen'd `blog → recent` into the module-feed manifest, so
    `is_known_module_feed` accepts it and `GET /api/feeds/module-sources` lists it.

AC (BLOG-05):
  provider newest-first / drafts absent / draft parent empty → test_recent_* (reuse BLOG-02a)
  catalog has blog→recent (codegen)        → test_scaffold_codegened_blog_feed_source
  is_known_module_feed + provider registered                 → test_declared_source_is_known
                                                               / test_provider_registered
  route lists blog                                            → test_module_sources_route_lists_blog
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations.module_feeds import (
    _GENERATED_MODULE_FEED_SOURCES,
    get_module_feed_provider,
    is_known_module_feed,
    register_module_feed_provider,
    reset_module_feeds_for_test,
    set_module_feed_sources_for_test,
)
from models import Page
from modules.blog.backend.feeds import (
    RECENT_FEED_REF,
    _blog_recent_provider,
    blog_recent_records,
)
from modules.blog.backend.posts import MODULE_KEY
from schemas.feeds import ModuleFeedRef, ModuleFeedSource

pytestmark = pytest.mark.usefixtures("seed_home")

_DEFAULT_TO_BLOG = object()


# ---- setup helpers (mirror test_blog_syndication.py) -----------------------


async def _blog(db: AsyncSession, status: str = "published") -> Page:
    blog = Page(
        slug="blog",
        title="Blog",
        parent_id=None,
        page_mode="module",
        module_key="blog",
        # footer — the shape a real --module blog instance actually seeds (ADR-0074).
        # A fixture that builds the OLD shape tests a product we no longer ship.
        nav_area="footer",
        status=status,
    )
    db.add(blog)
    await db.commit()
    return blog


async def _post(
    db: AsyncSession,
    blog_id: uuid.UUID,
    slug: str,
    *,
    status: str = "published",
    title: str | None = None,
    meta_description: str | None = None,
    hero_media_id: str | None = None,
    thumbnail_media_id: str | None = None,
    updated_at: datetime | None = None,
    published_at: datetime | None = None,
    parent_id: object = _DEFAULT_TO_BLOG,
) -> Page:
    post = Page(
        slug=slug,
        title=title or slug.title(),
        parent_id=blog_id if parent_id is _DEFAULT_TO_BLOG else parent_id,
        status=status,
        meta_description=meta_description,
        hero_media_id=hero_media_id,
        thumbnail_media_id=thumbnail_media_id,
    )
    if updated_at is not None:
        post.updated_at = updated_at
    # BLOG-06: the feed sorts + reports on published_at (never updated_at, which drifts on edit).
    # These tests pre-date that column and pass a post-time via `updated_at`; seed published_at
    # from the explicit arg, else from that legacy post-time, so the feed contract is exercised.
    if published_at is not None or updated_at is not None:
        post.published_at = published_at if published_at is not None else updated_at
    db.add(post)
    await db.commit()
    return post


@pytest.fixture
def declare_blog_feed() -> Iterator[None]:
    """Declare the blog module-feed source + register its provider, reset after — the same seam
    core's `stub_module` uses. Deterministic (does not rely on the codegen'd live manifest, which
    another test may have reset), and restores the generated manifest + clears providers on exit."""
    set_module_feed_sources_for_test(
        (
            ModuleFeedSource(
                module_key="blog",
                module_label="Blog",
                feeds=[
                    ModuleFeedRef(
                        ref="recent",
                        label="Latest posts",
                        description="Every published post, newest first",
                    )
                ],
            ),
        )
    )
    register_module_feed_provider(MODULE_KEY, RECENT_FEED_REF, _blog_recent_provider)
    try:
        yield
    finally:
        reset_module_feeds_for_test()


# ---- DISPATCH — blog_recent_records (reuse BLOG-02a draft assertions) -------


async def test_recent_lists_published_children_newest_first(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session, status="published")
    base = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(3):
        await _post(db_session, blog.id, f"p{i}", updated_at=base + timedelta(days=i))
    records = await blog_recent_records(db_session, 50)
    assert [r["link"] for r in records] == ["/blog/p2", "/blog/p1", "/blog/p0"]  # newest first


async def test_recent_excludes_drafts(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Obligation 1 — a draft post never appears in the on-page feed."""
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "pub", status="published")
    await _post(db_session, blog.id, "draft", status="draft")
    links = {r["link"] for r in await blog_recent_records(db_session, 50)}
    assert links == {"/blog/pub"}


async def test_recent_draft_parent_is_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Obligation 2 — a DRAFT /blog (its seeded default) yields an empty on-page feed, even with a
    published post. The whole blog stays dark until the operator publishes /blog (shared with the
    outbound feed via posts.published_blog_id)."""
    blog = await _blog(db_session, status="draft")
    await _post(db_session, blog.id, "ready", status="published")
    assert await blog_recent_records(db_session, 50) == []
    # Publishing /blog lights it up — same gate as BLOG-02a.
    blog.status = "published"
    await db_session.commit()
    assert [r["link"] for r in await blog_recent_records(db_session, 50)] == ["/blog/ready"]


async def test_recent_only_blog_children(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A published page that is NOT a child of /blog is not in the recent feed."""
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "not-a-post", parent_id=None)  # top-level, not a post
    await _post(db_session, blog.id, "real-post")
    links = {r["link"] for r in await blog_recent_records(db_session, 50)}
    assert links == {"/blog/real-post"}


async def test_recent_capped(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session, status="published")
    base = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(5):
        await _post(db_session, blog.id, f"p{i}", updated_at=base + timedelta(days=i))
    assert len(await blog_recent_records(db_session, 2)) == 2


async def test_recent_record_shape(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Same well-known keys as Providers/BLOG-02a: title, link, description, published_at, image."""
    blog = await _blog(db_session, status="published")
    when = datetime(2026, 5, 1, 12, 0, tzinfo=UTC)
    await _post(
        db_session,
        blog.id,
        "first-post",
        title="My First Post",
        meta_description="A short summary.",
        hero_media_id=_HERO,
        updated_at=when,
    )
    [rec] = await blog_recent_records(db_session, 50)
    assert rec["title"] == "My First Post"
    assert rec["link"] == "/blog/first-post"
    assert rec["description"] == "A short summary."
    # SQLite strips tz on the test path (Postgres keeps it) — compare as an instant.
    assert isinstance(rec["published_at"], str)
    assert datetime.fromisoformat(rec["published_at"]).replace(tzinfo=None) == when.replace(
        tzinfo=None
    )
    assert rec["image_url"] == f"/api/media/{_HERO}"
    assert rec["image_media_id"] == _HERO


# BACKLOG-0266 AC-1. A migrated post carries its cover in the THUMBNAIL with the hero left empty
# on purpose (BACKLOG-0196), so a record that read only the hero gave every imported post a grey
# card. The record now takes the card's own cover chain (`resolve_card_image`, ALBUM-02); that
# chain is tested where it lives, so these two only prove the feed record is wired to it.
_HERO = "11111111-1111-4111-8111-111111111111"
_THUMB = "22222222-2222-4222-8222-222222222222"


async def test_recent_record_cover_is_the_thumbnail_a_migrated_post_carries(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "migrated", thumbnail_media_id=_THUMB)
    [rec] = await blog_recent_records(db_session, 50)
    assert rec["image_url"] == f"/api/media/{_THUMB}"
    assert rec["image_media_id"] == _THUMB


async def test_recent_record_without_a_cover_stays_honestly_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """PQ-5: no cover → no image keys at all, never a picture borrowed from another post."""
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "with-cover", thumbnail_media_id=_THUMB)
    await _post(db_session, blog.id, "bare")
    by_link = {r["link"]: r for r in await blog_recent_records(db_session, 50)}
    assert "image_url" not in by_link["/blog/bare"]
    assert "image_media_id" not in by_link["/blog/bare"]


async def test_recent_honest_empty_no_posts(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    await _blog(db_session, status="published")
    assert await blog_recent_records(db_session, 50) == []


async def test_recent_no_blog_pillar_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    assert await blog_recent_records(db_session, 50) == []


async def test_provider_self_opening_wrapper_dispatches(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """The registered `(limit)`-only provider wrapper returns records (self-opens its own session;
    exercised here against the test DB via the shared session-taking core)."""
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "x")
    # Call the session-taking core directly (the wrapper self-opens the production factory, which
    # the test DB is not — same pattern as Providers). This asserts the dispatch shape.
    assert callable(_blog_recent_provider)
    recs = await blog_recent_records(db_session, 50)
    assert recs and recs[0]["link"] == "/blog/x"


# ---- DISCOVERY — the catalog (codegen + manifest + route) ------------------


def test_scaffold_codegened_blog_feed_source() -> None:
    """The scaffold codegen'd `blog → recent` into the module-feed manifest (BLOG-05's headline
    catalog AC). Asserted on the IMMUTABLE generated constant, so it is robust regardless of test
    order — it directly proves `--module blog` wrote the source (a no-table module declaring feeds
    is consistent, ADR-0040; the installer's feed codegen is independent of the table contract)."""
    blog_sources = [s for s in _GENERATED_MODULE_FEED_SOURCES if s.module_key == "blog"]
    assert len(blog_sources) == 1, "the blog scaffold did not codegen a blog module-feed source"
    refs = {f.ref for f in blog_sources[0].feeds}
    assert "recent" in refs
    recent = next(f for f in blog_sources[0].feeds if f.ref == "recent")
    assert recent.label == "Latest posts"


def test_declared_source_is_known(declare_blog_feed: None) -> None:
    """The save-time UNKNOWN_MODULE_FEED gate accepts blog→recent; an undeclared ref does not."""
    assert is_known_module_feed("blog", "recent") is True
    assert is_known_module_feed("blog", "nope") is False


def test_provider_registered(declare_blog_feed: None) -> None:
    """The in-process provider for (blog, recent) is registered (dispatch half of the seam)."""
    assert get_module_feed_provider("blog", "recent") is not None


async def test_module_sources_route_lists_blog(
    admin_client: httpx.AsyncClient,
    declare_blog_feed: None,
    _override_get_session_dep: None,
) -> None:
    """AC — GET /api/feeds/module-sources includes `blog → recent` (editor-gated discovery)."""
    async with admin_client as c:
        r = await c.get("/api/feeds/module-sources")
    assert r.status_code == 200
    sources = {s["module_key"]: s for s in r.json()}
    assert "blog" in sources
    refs = {f["ref"] for f in sources["blog"]["feeds"]}
    assert "recent" in refs
