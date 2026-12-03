"""Whole-blog outbound feed (BLOG-08, ADR-0034) — GET /api/modules/blog/feed.

RUN CONTEXT: executes in a `--module blog` scaffold (a vendored instance), NOT the Tailor
repo — there `modules.blog.backend` is importable, the scaffold-generated `main.py` includes
the blog router (which now mounts the `/feed` endpoint), and the core fixtures live in the
instance's top-level `tests/conftest.py`. Cannot run from the framework repo (no assembled
instance, no core test harness on the path).

Two layers, mirroring the per-tag feed's test (test_blog_syndication.py):
  - UNIT — the shared dispatch core `blog_recent_records(session, limit)`: proves ordering is
    by the real `published_at` (BLOG-06), not insertion/created_at, and the bound is honoured.
    (Draft obligations + record shape + cap are also covered in test_blog_module_feed.py, which
    exercises the SAME core; here we add the published_at-ordering proof BLOG-08 turns on.)
  - ROUTE — `GET /api/modules/blog/feed` end-to-end via the anon client (public, no auth): the
    honest-status envelope, all-published newest-first, draft-safety (draft post + draft pillar),
    and empty-honest (200, not 404).

AC map (BLOG-08):
  AC-08.01 all-published / newest-by-published_at / bounded
      → test_records_ordered_by_published_at / test_records_bounded
      → test_route_all_published_newest
  AC-08.02 valid feed envelope + record shape  → test_route_record_shape
      (RSS 2.0 XML well-formedness is serialized on the frontend —
       app/lib/rss-feed.test.ts:buildRss)
  AC-08.03 draft-safe                          → test_route_draft_post_absent
                                               / test_route_draft_pillar_empty
  AC-08.05 empty is honest (200, not 404)      → test_route_empty_is_honest_200
                                               / test_route_no_pillar_empty
  AC-08.06 no regression to /rss/tag/{slug}     → covered by test_blog_syndication.py (unchanged)

The whole-blog feed's draft filter is single-sourced in posts.py (shared with the tag +
module-feed seams, Orly): a draft post AND a draft/absent `/blog` pillar are both absent for the
anonymous caller — asserted here with a draft post present and with a draft pillar present.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations.base import MAX_ITEMS_PER_FEED
from models import Page

# Importing the module runs its boot-time registration side effects (harmless here).
from modules.blog.backend.feeds import blog_recent_records

pytestmark = pytest.mark.usefixtures("seed_home")

_DEFAULT_TO_BLOG = object()

_FEED_URL = "/api/modules/blog/feed"


# ---- setup helpers (mirror test_blog_module_feed.py, + explicit published_at) ----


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
    )
    if published_at is not None:
        post.published_at = published_at
    db.add(post)
    await db.commit()
    return post


def _links(items: list[dict[str, object]]) -> list[str]:
    return [str(i["link"]) for i in items]


# ---- UNIT — the shared dispatch core (published_at ordering + bound) --------


async def test_records_ordered_by_published_at(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-08.01 — newest-first by the REAL publish date (BLOG-06), not insertion/created_at.

    Insert oldest→mid→newest by published_at but in an order whose created_at (= insertion)
    would sort DIFFERENTLY. Only a published_at sort yields [new, mid, old]; a created_at sort
    would yield [mid, new, old]. This is the ordering assertion BLOG-08 relies on."""
    blog = await _blog(db_session, status="published")
    jan = datetime(2026, 1, 1, tzinfo=UTC)
    await _post(db_session, blog.id, "old", published_at=jan)
    await _post(db_session, blog.id, "new", published_at=jan + timedelta(days=60))
    await _post(db_session, blog.id, "mid", published_at=jan + timedelta(days=30))
    records = await blog_recent_records(db_session, MAX_ITEMS_PER_FEED)
    assert _links(records) == ["/blog/new", "/blog/mid", "/blog/old"]


async def test_records_bounded(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """AC-08.01 — the item count is bounded. The route passes MAX_ITEMS_PER_FEED; the core
    honours any cap. (The route-level cap constant is also covered by test_recent_capped.)"""
    blog = await _blog(db_session, status="published")
    base = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(5):
        await _post(db_session, blog.id, f"p{i}", published_at=base + timedelta(days=i))
    assert len(await blog_recent_records(db_session, 3)) == 3


# ---- ROUTE — GET /api/modules/blog/feed ------------------------------------


async def test_route_all_published_newest(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-08.01/08.02 — the public route returns every published post, newest-first, status ok."""
    blog = await _blog(db_session, status="published")
    jan = datetime(2026, 1, 1, tzinfo=UTC)
    await _post(db_session, blog.id, "old", published_at=jan)
    await _post(db_session, blog.id, "new", published_at=jan + timedelta(days=30))
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "blog"
    assert body["status"] == "ok"
    assert _links(body["items"]) == ["/blog/new", "/blog/old"]


async def test_route_record_shape(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-08.02 — each item carries the well-known feed keys (title / link / description /
    published_at / image_url) the frontend serializer maps onto RSS <item>."""
    blog = await _blog(db_session, status="published")
    when = datetime(2026, 5, 1, 12, 0, tzinfo=UTC)
    await _post(
        db_session,
        blog.id,
        "first-post",
        title="My First Post",
        meta_description="A short summary.",
        hero_media_id="11111111-1111-4111-8111-111111111111",
        published_at=when,
    )
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    [rec] = r.json()["items"]
    assert rec["title"] == "My First Post"
    assert rec["link"] == "/blog/first-post"
    assert rec["description"] == "A short summary."
    assert isinstance(rec["published_at"], str)
    assert datetime.fromisoformat(rec["published_at"]).replace(tzinfo=None) == when.replace(
        tzinfo=None
    )
    assert rec["image_url"] == "/api/media/11111111-1111-4111-8111-111111111111"


async def test_route_draft_post_absent(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-08.03 (obligation 1) — a draft post never reaches the anonymous whole-blog feed."""
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "pub", status="published")
    await _post(db_session, blog.id, "draft", status="draft")
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    assert _links(r.json()["items"]) == ["/blog/pub"]


async def test_route_draft_pillar_empty(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-08.03 (obligation 2) — a DRAFT /blog (its seeded default) yields a valid EMPTY feed
    (200), even with a published post: the whole blog stays dark until /blog is published."""
    blog = await _blog(db_session, status="draft")
    await _post(db_session, blog.id, "ready", status="published")
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "empty"
    assert body["items"] == []


async def test_route_empty_is_honest_200(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-08.05 — a published /blog with zero posts is a valid EMPTY feed (200), not a 404."""
    await _blog(db_session, status="published")
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "empty"
    assert body["items"] == []


async def test_route_no_pillar_empty(
    anon_client: httpx.AsyncClient,
    _override_get_session_dep: None,
) -> None:
    """AC-08.05 — no /blog pillar at all → still a valid empty feed (200), never a 404/500."""
    async with anon_client as c:
        r = await c.get(_FEED_URL)
    assert r.status_code == 200
    assert r.json()["items"] == []
