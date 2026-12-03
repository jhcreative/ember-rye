"""Blog tag-syndication provider (BLOG-02a, ADR-0039 §4) — published posts in `/rss/tag/{slug}`.

Runs in a `--module blog` scaffold. Two layers:
  - UNIT: `blog_posts_in_tag_records(session, slug, limit)` against the test DB — the two
    draft-filter obligations, the record shape, ordering + cap, and honest-empty cases.
  - ROUTE: `GET /api/feeds/tag/{slug}` end-to-end, with the blog provider bound to the test
    session (the registered provider self-opens the production factory, like Providers' — so the
    route test installs a test-session-bound provider via the tag_syndication test seam).

AC map (BLOG-02a):
  AC-BLOG02.01 registered-on-the-seam   → test_import_registers_blog_provider
  AC-BLOG02.02 published-only post+parent → test_draft_post_absent
                                            / test_draft_parent_suppresses_all
                                            / test_fresh_install_blog_is_draft_feed_empty
  AC-BLOG02.03 correct records            → test_record_shape / test_newest_first_and_capped
  AC-BLOG02.04 honest empty / unknown     → test_known_tag_no_published_posts_is_empty
                                            / test_unknown_tag_empty / route test unknown→404
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations import tag_syndication as ts
from models import Page, Tag, page_tags

# The `from ... import` below also loads the module, running its boot-time provider registration.
from modules.blog.backend.syndication import (
    MODULE_KEY,
    blog_posts_in_tag_records,
)

pytestmark = pytest.mark.usefixtures("seed_home")


@pytest.fixture
def restore_providers() -> Iterator[None]:
    """Snapshot + restore the tag-syndication provider map around a route test (the blog conftest
    only isolates the SEED registry; this is the syndication registry). Same seam core uses."""
    saved = ts.snapshot_tag_syndication_providers()
    yield
    ts.set_tag_syndication_providers_for_test(saved)


# ---- setup helpers ---------------------------------------------------------


# Sentinel so a caller can pass `parent_id=None` to mean "explicitly TOP-LEVEL" (distinct from
# the default "make it a child of /blog"). `None` is a real, meaningful parent_id value.
_DEFAULT_TO_BLOG = object()


async def _tag(db: AsyncSession, slug: str = "t") -> Tag:
    tag = Tag(slug=slug, name=slug.title())
    db.add(tag)
    await db.commit()
    return tag


async def _blog(db: AsyncSession, status: str = "published") -> Page:
    """The /blog pillar (BLOG-01 shape) — top-level, module-mode. `status` drives obligation 2."""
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
    tag_ids: tuple[uuid.UUID, ...] = (),
    title: str | None = None,
    meta_description: str | None = None,
    hero_media_id: str | None = None,
    updated_at: datetime | None = None,
    published_at: datetime | None = None,
    parent_id: object = _DEFAULT_TO_BLOG,
) -> Page:
    """A blog post = a CORE child page of /blog. Pass `parent_id=None` to make an explicitly
    TOP-LEVEL page instead (to test a non-/blog page is excluded)."""
    resolved_parent = blog_id if parent_id is _DEFAULT_TO_BLOG else parent_id
    post = Page(
        slug=slug,
        title=title or slug.title(),
        parent_id=resolved_parent,
        status=status,
        meta_description=meta_description,
        hero_media_id=hero_media_id,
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
    for tid in tag_ids:
        await db.execute(insert(page_tags).values(page_id=post.id, tag_id=tid))
    await db.commit()
    return post


# ---- AC-BLOG02.01 — registered on the existing seam ------------------------


def test_import_registers_blog_provider() -> None:
    """AC-BLOG02.01 — importing the blog backend registered a 'blog' tag-syndication provider on
    the existing seam (boot import side-effect via router.py → `from . import syndication`)."""
    assert MODULE_KEY == "blog"
    assert MODULE_KEY in ts.snapshot_tag_syndication_providers()


# ---- AC-BLOG02.02 — published-only, post AND parent (Orly, BP-6) ------------


async def test_published_post_under_published_blog_is_syndicated(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "hello-world", status="published", tag_ids=(tag.id,))

    records = await blog_posts_in_tag_records(db_session, "t", 50)
    assert [r["title"] for r in records] == ["Hello-World"]


async def test_draft_post_absent(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Obligation 1 — a DRAFT post never reaches the public feed, even under a published /blog."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "pub", status="published", tag_ids=(tag.id,))
    await _post(db_session, blog.id, "secret-draft", status="draft", tag_ids=(tag.id,))

    slugs = {r["link"] for r in await blog_posts_in_tag_records(db_session, "t", 50)}
    assert "/blog/pub" in slugs
    assert "/blog/secret-draft" not in slugs


async def test_draft_parent_suppresses_all(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Obligation 2 (the headline draft-parent assertion) — if /blog itself is DRAFT, NONE of its
    children syndicate, even a PUBLISHED post. The whole blog is embargoed behind its parent."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="draft")  # /blog is draft
    await _post(db_session, blog.id, "would-be-public", status="published", tag_ids=(tag.id,))

    records = await blog_posts_in_tag_records(db_session, "t", 50)
    assert records == []


async def test_fresh_install_blog_is_draft_feed_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """The draft-DEFAULT reinforcement (Angela's explicit ask): on a fresh install /blog is
    seeded DRAFT (BLOG-01), so the blog feed is empty until the operator publishes /blog — even
    with a published, tagged post already authored. Proven here via the draft-parent path."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="draft")  # the seeded default state
    await _post(db_session, blog.id, "ready", status="published", tag_ids=(tag.id,))

    assert await blog_posts_in_tag_records(db_session, "t", 50) == []
    # And the moment the operator publishes /blog, the post appears — the gate is the parent status.
    blog.status = "published"
    await db_session.commit()
    links = [r["link"] for r in await blog_posts_in_tag_records(db_session, "t", 50)]
    assert links == ["/blog/ready"]


async def test_only_blog_children_syndicate(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A published, tagged page that is NOT a child of /blog (e.g. a top-level page or another
    pillar's child) is not in the BLOG feed — the provider scopes to /blog's own posts."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    # A top-level page tagged #t — published, but not a blog post.
    await _post(
        db_session, blog.id, "not-a-post", status="published", tag_ids=(tag.id,), parent_id=None
    )
    await _post(db_session, blog.id, "real-post", status="published", tag_ids=(tag.id,))

    links = {r["link"] for r in await blog_posts_in_tag_records(db_session, "t", 50)}
    assert links == {"/blog/real-post"}


# ---- AC-BLOG02.03 — correct records ----------------------------------------


async def test_record_shape(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Each record carries the well-known keys: title, link=the post's public URL, description,
    published_at (ISO), image_url when the post has a hero."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    when = datetime(2026, 5, 1, 12, 0, tzinfo=UTC)
    await _post(
        db_session,
        blog.id,
        "first-post",
        status="published",
        tag_ids=(tag.id,),
        title="My First Post",
        meta_description="A short summary.",
        hero_media_id="11111111-1111-4111-8111-111111111111",
        updated_at=when,
    )
    [rec] = await blog_posts_in_tag_records(db_session, "t", 50)
    assert rec["title"] == "My First Post"
    assert rec["link"] == "/blog/first-post"
    assert rec["description"] == "A short summary."
    # published_at is the stored updated_at, isoformatted. Compare as an INSTANT (tz-naive): the
    # SQLite test path stores datetimes without tzinfo, so an exact-string compare to the tz-aware
    # `when` would be a false failure — production (Postgres timestamptz) keeps the offset.
    assert isinstance(rec["published_at"], str)
    assert datetime.fromisoformat(rec["published_at"]).replace(tzinfo=None) == when.replace(
        tzinfo=None
    )
    assert rec["image_url"] == "/api/media/11111111-1111-4111-8111-111111111111"


async def test_record_omits_optional_fields_when_absent(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """No meta_description → empty description (honest, not a fake); no hero → no image_url key."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    await _post(db_session, blog.id, "bare", status="published", tag_ids=(tag.id,))
    [rec] = await blog_posts_in_tag_records(db_session, "t", 50)
    assert rec["description"] == ""
    assert "image_url" not in rec


async def test_newest_first_and_capped(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Most-recent first (by published_at, BLOG-06), and the `limit` cap is honored."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    base = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(5):
        await _post(
            db_session,
            blog.id,
            f"p{i}",
            status="published",
            tag_ids=(tag.id,),
            updated_at=base + timedelta(days=i),  # p4 newest
        )
    records = await blog_posts_in_tag_records(db_session, "t", 3)
    assert [r["link"] for r in records] == ["/blog/p4", "/blog/p3", "/blog/p2"]  # newest 3


# ---- AC-BLOG02.04 — honest empty / unknown ---------------------------------


async def test_known_tag_no_published_posts_is_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A known tag with no PUBLISHED blog post → a valid empty contribution, no fake item."""
    await _tag(db_session)
    await _blog(db_session, status="published")
    assert await blog_posts_in_tag_records(db_session, "t", 50) == []


async def test_unknown_tag_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    await _blog(db_session, status="published")
    assert await blog_posts_in_tag_records(db_session, "ghost", 50) == []


async def test_no_blog_pillar_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """No /blog pillar at all (module logic robust even if the seed hasn't run) → empty."""
    await _tag(db_session)
    assert await blog_posts_in_tag_records(db_session, "t", 50) == []


# ---- Route end-to-end (GET /api/feeds/tag/{slug}) --------------------------


def _bind_to_session(session: AsyncSession):
    """A provider that runs the REAL query against the test session (the registered provider
    self-opens the production factory, which the test DB is not — same shape as Providers). This
    exercises the route's aggregation + the real query + both draft obligations end-to-end."""

    async def provider(slug: str, limit: int) -> list[dict[str, object]]:
        return await blog_posts_in_tag_records(session, slug, limit)

    return provider


async def test_route_published_post_appears_in_feed(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    restore_providers: None,
    _override_get_session_dep: None,
) -> None:
    """End-to-end: a published post tagged #t under a PUBLISHED /blog appears in GET
    /api/feeds/tag/t (AC-BLOG02.01/03), status 'ok'."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="published")
    await _post(
        db_session, blog.id, "live-post", status="published", tag_ids=(tag.id,), title="Live Post"
    )
    ts.set_tag_syndication_providers_for_test({"blog": _bind_to_session(db_session)})

    async with anon_client as c:
        r = await c.get("/api/feeds/tag/t")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert [it["title"] for it in body["items"]] == ["Live Post"]
    assert body["items"][0]["link"] == "/blog/live-post"


async def test_route_draft_parent_yields_empty_feed(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    restore_providers: None,
    _override_get_session_dep: None,
) -> None:
    """End-to-end obligation 2: the SAME published post under a DRAFT /blog yields an honest-empty
    feed (200, status 'empty', no items) — never a 200 masking a draft leak."""
    tag = await _tag(db_session)
    blog = await _blog(db_session, status="draft")
    await _post(db_session, blog.id, "live-post", status="published", tag_ids=(tag.id,))
    ts.set_tag_syndication_providers_for_test({"blog": _bind_to_session(db_session)})

    async with anon_client as c:
        r = await c.get("/api/feeds/tag/t")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "empty"
    assert body["items"] == []


async def test_route_unknown_tag_is_404(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    restore_providers: None,
    _override_get_session_dep: None,
) -> None:
    """AC-BLOG02.04 — an unknown core tag is the route's existing 404, not a 200 empty."""
    ts.set_tag_syndication_providers_for_test({"blog": _bind_to_session(db_session)})
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/no-such-tag")
    assert r.status_code == 404


# ---- BACKLOG-0247 — the tag counter agrees with the provider, in one query ------


async def test_counts_by_tag_agree_with_the_records_in_one_query(db_session: AsyncSession) -> None:
    """The counter `/api/feeds/tags` uses gives, for every tag, exactly the number of records
    the per-tag provider returns, with the same two obligations: draft posts and non-/blog pages
    are not counted, a tag with nothing published is absent. It does so in one query, where the
    provider it replaces took one per tag."""
    from sqlalchemy import event

    from modules.blog.backend.syndication import blog_post_counts_by_tag

    blog = await _blog(db_session)
    tags = [await _tag(db_session, f"c{i}") for i in range(6)]
    for i, tag in enumerate(tags[:4]):
        for j in range(i + 1):
            await _post(db_session, blog.id, f"p{i}-{j}", tag_ids=(tag.id,))
    await _post(db_session, blog.id, "draft", status="draft", tag_ids=(tags[0].id,))
    await _post(db_session, blog.id, "top", parent_id=None, tag_ids=(tags[0].id,))

    statements: list[str] = []

    def _count(*args: object) -> None:
        statements.append(str(args[2]))

    engine = db_session.get_bind()
    event.listen(engine, "before_cursor_execute", _count)
    try:
        counts = await blog_post_counts_by_tag(db_session)
    finally:
        event.remove(engine, "before_cursor_execute", _count)

    for tag in tags:
        records = await blog_posts_in_tag_records(db_session, tag.slug, 1000)
        assert counts.get(tag.slug, 0) == len(records), tag.slug
    assert counts == {"c0": 1, "c1": 2, "c2": 3, "c3": 4}
    assert len(statements) <= 2  # the published-/blog check + one grouped count


async def test_counts_by_tag_is_empty_while_the_blog_is_draft(db_session: AsyncSession) -> None:
    from modules.blog.backend.syndication import blog_post_counts_by_tag

    blog = await _blog(db_session, status="draft")
    tag = await _tag(db_session, "c")
    await _post(db_session, blog.id, "p", tag_ids=(tag.id,))
    assert await blog_post_counts_by_tag(db_session) == {}


def test_import_registers_blog_tag_counter() -> None:
    assert MODULE_KEY in ts.tag_count_providers()
