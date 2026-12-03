"""Blog post-detail chrome (BLOG-10) — prev/next + related + the chrome endpoint.

Runs in a `--module blog` scaffold (vendored), like the other blog backend tests: it needs
core's `models`, the core test fixtures re-exported by the blog conftest, and the blog router
mounted into the instance `main.py` (which is what exposes `/api/modules/blog/posts/{slug}/chrome`).

Two layers:
  - UNIT: `adjacent_published_posts` / `related_published_posts` against the test DB — the
    total-order adjacency, the ends (None, no dead link), the published-only obligation, and
    the related-by-tag selection (shared-tag, newest-first, exclude-self, bounded, honest-empty).
  - ROUTE: `GET /api/modules/blog/posts/{slug}/chrome` end-to-end — the honest-empty payload
    shape, tags→hub data, the draft-visibility gate (anon 404 / preview reveal), and the
    draft-parent embargo (tags still render, nav/related empty).

AC map (BLOG-10):
  AC-10.03 tags        → test_route_returns_tags / test_route_draft_parent_*
  AC-10.04 prev/next   → test_adjacent_* (unit) / test_route_prev_next
  AC-10.05 related     → test_related_* (unit) / test_route_related
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page, Tag, page_tags
from modules.blog.backend.posts import (
    adjacent_published_posts,
    published_blog_id,
    related_published_posts,
)

pytestmark = pytest.mark.usefixtures("seed_home")

_BASE = datetime(2026, 1, 1, tzinfo=UTC)


# ---- setup helpers (mirror test_blog_syndication) --------------------------

_DEFAULT_TO_BLOG = object()


async def _tag(db: AsyncSession, slug: str = "t") -> Tag:
    tag = Tag(slug=slug, name=slug.title())
    db.add(tag)
    await db.commit()
    return tag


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
    tag_ids: tuple[uuid.UUID, ...] = (),
    title: str | None = None,
    published_at: datetime | None = None,
    parent_id: object = _DEFAULT_TO_BLOG,
) -> Page:
    """A blog post = a core child page of /blog. `published_at` drives the adjacency/related
    order (BLOG-06's real publish date); left None for a draft."""
    resolved_parent = blog_id if parent_id is _DEFAULT_TO_BLOG else parent_id
    post = Page(
        slug=slug,
        title=title or slug.title(),
        parent_id=resolved_parent,
        status=status,
        published_at=published_at,
    )
    db.add(post)
    await db.commit()
    for tid in tag_ids:
        await db.execute(insert(page_tags).values(page_id=post.id, tag_id=tid))
    await db.commit()
    return post


# ---- AC-10.04 · prev/next (unit) -------------------------------------------


async def test_adjacent_returns_newer_and_older(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Middle post → its immediate newer + older published siblings.

    Total order is by published_at.
    """
    blog = await _blog(db_session)
    older = await _post(db_session, blog.id, "older", published_at=_BASE)
    mid = await _post(db_session, blog.id, "mid", published_at=_BASE + timedelta(days=1))
    newer = await _post(db_session, blog.id, "newer", published_at=_BASE + timedelta(days=2))

    got_newer, got_older = await adjacent_published_posts(db_session, blog.id, mid)
    assert got_newer is not None and got_newer.slug == "newer"
    assert got_older is not None and got_older.slug == "older"
    # And the two ends have exactly one neighbour each — no dead link (AC-10.04).
    # newest has no newer; oldest has no older
    assert (await adjacent_published_posts(db_session, blog.id, newer))[0] is None
    assert (await adjacent_published_posts(db_session, blog.id, older))[1] is None


async def test_adjacent_skips_drafts(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A DRAFT sibling is never an adjacency target (obligation 1) — the neighbour is the nearest
    PUBLISHED post across the draft."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "older-pub", published_at=_BASE)
    await _post(
        db_session, blog.id, "older-draft", status="draft", published_at=_BASE + timedelta(hours=12)
    )
    mid = await _post(db_session, blog.id, "mid", published_at=_BASE + timedelta(days=1))

    _newer, older = await adjacent_published_posts(db_session, blog.id, mid)
    assert older is not None and older.slug == "older-pub"  # the draft between them is skipped


async def test_adjacent_of_a_draft_is_none(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A draft has no position in the published timeline → (None, None), even flanked by posts."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "a", published_at=_BASE)
    draft = await _post(
        db_session, blog.id, "d", status="draft", published_at=_BASE + timedelta(days=1)
    )
    await _post(db_session, blog.id, "b", published_at=_BASE + timedelta(days=2))
    assert await adjacent_published_posts(db_session, blog.id, draft) == (None, None)


async def test_adjacent_ties_are_deterministic(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """Two posts sharing a publish instant are still totally ordered (the id tiebreak) — the pair
    are each other's neighbours, never both 'newest' with the middle unreachable."""
    blog = await _blog(db_session)
    a = await _post(db_session, blog.id, "a", published_at=_BASE)
    b = await _post(db_session, blog.id, "b", published_at=_BASE)  # same instant
    na, oa = await adjacent_published_posts(db_session, blog.id, a)
    nb, ob = await adjacent_published_posts(db_session, blog.id, b)
    # Exactly one direction links them; the far side of each is None (only two posts exist).
    linked = {s.slug for s in (na, oa) if s} | {s.slug for s in (nb, ob) if s}
    assert linked == {"a", "b"}


# ---- AC-10.05 · related-by-tag (unit) --------------------------------------


async def test_related_shares_tag_newest_first_excludes_self(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session)
    t1 = await _tag(db_session, "t1")
    t2 = await _tag(db_session, "t2")
    current = await _post(
        db_session, blog.id, "current", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=5)
    )
    await _post(
        db_session, blog.id, "r-new", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=4)
    )
    await _post(
        db_session, blog.id, "r-old", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=1)
    )
    await _post(db_session, blog.id, "unrelated", tag_ids=(t2.id,), published_at=_BASE)

    rel = await related_published_posts(db_session, blog.id, current, 6)
    assert [p.slug for p in rel] == ["r-new", "r-old"]  # newest-first, self + unrelated excluded


async def test_related_dedupes_multi_tag_and_skips_drafts(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session)
    t1 = await _tag(db_session, "t1")
    t2 = await _tag(db_session, "t2")
    current = await _post(
        db_session,
        blog.id,
        "current",
        tag_ids=(t1.id, t2.id),
        published_at=_BASE + timedelta(days=5),
    )
    # Shares BOTH tags — must appear exactly once, not twice.
    await _post(
        db_session, blog.id, "both", tag_ids=(t1.id, t2.id), published_at=_BASE + timedelta(days=3)
    )
    # A DRAFT sharing a tag is never related (obligation 1).
    await _post(
        db_session, blog.id, "hidden", status="draft", tag_ids=(t1.id,), published_at=_BASE
    )
    rel = await related_published_posts(db_session, blog.id, current, 6)
    assert [p.slug for p in rel] == ["both"]


async def test_related_is_bounded(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session)
    t1 = await _tag(db_session, "t1")
    current = await _post(
        db_session, blog.id, "current", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=20)
    )
    for i in range(8):
        await _post(
            db_session, blog.id, f"r{i}", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=i)
        )
    rel = await related_published_posts(db_session, blog.id, current, 3)
    assert len(rel) == 3  # bounded by the cap


async def test_related_no_tags_is_empty(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A post with no tags has no related surface — honest-empty (AC-10.05)."""
    blog = await _blog(db_session)
    current = await _post(db_session, blog.id, "lonely", published_at=_BASE)
    assert await related_published_posts(db_session, blog.id, current, 6) == []


# ---- Route end-to-end (GET /api/modules/blog/posts/{slug}/chrome) ----------


async def test_route_returns_tags_prev_next_related(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-10.03/04/05 in one payload.

    The middle post's tags, both neighbours, and its related list.
    """
    blog = await _blog(db_session)
    t1 = await _tag(db_session, "t1")
    await _post(db_session, blog.id, "older", tag_ids=(t1.id,), published_at=_BASE)
    await _post(
        db_session, blog.id, "mid", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=1)
    )
    await _post(
        db_session, blog.id, "newer", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=2)
    )

    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/mid/chrome")
    assert r.status_code == 200
    body = r.json()
    assert [t["slug"] for t in body["tags"]] == ["t1"]
    assert body["newer"]["slug"] == "newer"
    assert body["older"]["slug"] == "older"
    # Related excludes self; the immediate neighbours are themselves related (they share
    # t1), newest-first.
    assert [p["slug"] for p in body["related"]] == ["newer", "older"]


async def test_route_ends_have_no_dead_link(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """AC-10.04 — the newest post's `newer` is null (no dead link at the end)."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "only", published_at=_BASE)
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/only/chrome")
    assert r.status_code == 200
    body = r.json()
    assert body["newer"] is None and body["older"] is None
    assert body["related"] == []  # no tags → honest-empty


async def test_route_returns_effective_card_cover(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Part A — the chrome carries the post's AUTHORED cover (BACKLOG-0254: thumbnail, else hero).
    A post with a THUMBNAIL (not a hero) surfaces that thumbnail as `card_media_id` (+ its
    focal), which is exactly the seeded-post case that left the old heroMediaId-sourced featured
    image blank."""
    blog = await _blog(db_session)
    thumb = "11111111-1111-4111-8111-111111111111"
    post = await _post(db_session, blog.id, "loaf", published_at=_BASE)
    post.thumbnail_media_id = thumb
    post.thumbnail_focal_x = 0.4
    post.thumbnail_focal_y = 0.6
    await db_session.commit()

    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/loaf/chrome")
    assert r.status_code == 200
    body = r.json()
    assert body["card_media_id"] == thumb
    assert body["card_focal_x"] == 0.4
    assert body["card_focal_y"] == 0.6


async def test_route_no_cover_is_null(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """A post that resolves NO cover → `card_media_id` null (the template renders no featured
    image — honest-empty, PQ-5), never a fabricated or broken cover."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "bare", published_at=_BASE)
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/bare/chrome")
    assert r.status_code == 200
    body = r.json()
    assert body["card_media_id"] is None
    assert body["card_focal_x"] is None
    assert body["card_focal_y"] is None


async def _media(db: AsyncSession, width: int | None, height: int | None) -> str:
    """A media row with a known (or unknown) intrinsic size — the pair the fold reserves."""
    media_id = uuid.uuid4()
    db.add(
        Media(
            id=media_id,
            filename="cover.webp",
            content_type="image/webp",
            size_bytes=1,
            storage_key=f"cover-{media_id}.webp",
            width=width,
            height=height,
        )
    )
    await db.commit()
    return str(media_id)


async def test_route_returns_cover_intrinsic_size(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """BACKLOG-0204 — the chrome carries the cover's INTRINSIC pair, so the fold can reserve the
    picture's real box before it decodes (without it the <img> lays out 0px tall and the post
    body jumps by the cover's height: 0.16 CLS on rockstarblends.com)."""
    blog = await _blog(db_session)
    cover = await _media(db_session, 1613, 900)
    post = await _post(db_session, blog.id, "sized", published_at=_BASE)
    post.thumbnail_media_id = cover
    await db_session.commit()
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/sized/chrome")
    assert r.status_code == 200
    body = r.json()
    assert body["card_media_id"] == cover
    assert (body["card_width"], body["card_height"]) == (1613, 900)


async def test_route_cover_size_unknown_is_null_not_zero(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """A cover whose dimensions were never probed (NULL on the row), or whose id has no media
    row at all, reports null — never 0 and never a guess: the template then renders the fold
    exactly as before, and a zero would reach markup as `width="0"`."""
    blog = await _blog(db_session)
    unprobed = await _media(db_session, None, None)
    a = await _post(db_session, blog.id, "unprobed", published_at=_BASE)
    a.thumbnail_media_id = unprobed
    b = await _post(db_session, blog.id, "orphan", published_at=_BASE + timedelta(days=1))
    b.thumbnail_media_id = "33333333-3333-4333-8333-333333333333"  # no media row
    await db_session.commit()
    async with anon_client as c:
        for slug in ("unprobed", "orphan"):
            body = (await c.get(f"/api/modules/blog/posts/{slug}/chrome")).json()
            assert body["card_media_id"] is not None
            assert body["card_width"] is None and body["card_height"] is None


async def test_route_no_cover_has_no_size(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """No cover → no size, and no dimensions query is needed to say so."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "bare", published_at=_BASE)
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/bare/chrome")).json()
    assert body["card_width"] is None and body["card_height"] is None


async def test_route_draft_parent_still_resolves_cover_size(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The draft-/blog early return carries the size too — the cover is the post's property,
    and a post under a draft pillar previewed by its author must not shift either."""
    blog = await _blog(db_session, status="draft")
    cover = await _media(db_session, 1200, 1600)
    post = await _post(db_session, blog.id, "d", published_at=_BASE)
    post.thumbnail_media_id = cover
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/d/chrome")).json()
    assert (body["card_width"], body["card_height"]) == (1200, 1600)


async def test_route_draft_parent_still_resolves_cover(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The cover is a property of THE POST, not the cluster: under a DRAFT /blog (nav/related
    embargoed, obligation 2) a published post still resolves its featured cover."""
    blog = await _blog(db_session, status="draft")
    thumb = "22222222-2222-4222-8222-222222222222"
    post = await _post(db_session, blog.id, "b", published_at=_BASE)
    post.thumbnail_media_id = thumb
    await db_session.commit()
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/b/chrome")
    assert r.status_code == 200
    body = r.json()
    # nav/related embargoed, but the cover still resolves.
    assert body["newer"] is None and body["older"] is None and body["related"] == []
    assert body["card_media_id"] == thumb


async def test_route_draft_post_404_for_anon(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """A draft post's chrome 404s for the public — the same lifecycle gate core applies, so the
    route never confirms a draft's existence."""
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "secret", status="draft", published_at=None)
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/secret/chrome")
    assert r.status_code == 404


async def test_route_draft_post_visible_under_admin_preview(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """PQ-23 — an authenticated `?preview=1` reveals a DRAFT post's chrome (its tags), so the editor
    preview shows what will publish. Nav/related stay empty (a draft has no timeline slot)."""
    blog = await _blog(db_session)
    t1 = await _tag(db_session, "t1")
    await _post(db_session, blog.id, "draft-post", status="draft", tag_ids=(t1.id,))
    async with admin_client as c:
        r = await c.get("/api/modules/blog/posts/draft-post/chrome?preview=1")
    assert r.status_code == 200
    body = r.json()
    assert [t["slug"] for t in body["tags"]] == ["t1"]
    assert body["newer"] is None and body["older"] is None
    assert body["related"] == []


async def test_route_draft_parent_embargoes_nav_but_keeps_tags(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Obligation 2 — under a DRAFT /blog the public neighbour/related queries return nothing, yet a
    (published) post still renders its own tags. Honest: no dead links, no leaked siblings."""
    blog = await _blog(db_session, status="draft")
    t1 = await _tag(db_session, "t1")
    await _post(db_session, blog.id, "a", tag_ids=(t1.id,), published_at=_BASE)
    await _post(db_session, blog.id, "b", tag_ids=(t1.id,), published_at=_BASE + timedelta(days=1))

    # published_blog_id is None (obligation 2), so the endpoint short-circuits nav/related.
    assert await published_blog_id(db_session) is None
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/b/chrome")
    assert r.status_code == 200
    body = r.json()
    assert [t["slug"] for t in body["tags"]] == ["t1"]
    assert body["newer"] is None and body["older"] is None and body["related"] == []


async def test_route_unknown_post_404(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    await _blog(db_session)
    async with anon_client as c:
        r = await c.get("/api/modules/blog/posts/ghost/chrome")
    assert r.status_code == 404


# ---- BACKLOG-0219: the cover's own alt ---------------------------------------


async def test_route_cover_alt_is_the_alt_authored_for_that_picture(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The cover (a Cover Image with no alt of its own) takes the alt the author wrote for the
    SAME picture where it is placed in the body — a Section figure here — not the post title."""
    blog = await _blog(db_session)
    cover = "44444444-4444-4444-8444-444444444444"
    post = await _post(db_session, blog.id, "hemp", published_at=_BASE)
    post.thumbnail_media_id = cover
    post.blocks = [
        {
            "type": "section",
            "image": {
                "type": "figure",
                "media_id": cover,
                "alt": " Hemp in flower, Kentucky ",
                "placement": "float-right",
            },
        }
    ]
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/hemp/chrome")).json()
    assert body["card_media_id"] == cover
    assert body["card_alt"] == "Hemp in flower, Kentucky"


async def test_route_cover_alt_from_a_gallery_item(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    blog = await _blog(db_session)
    cover = "55555555-5555-4555-8555-555555555555"
    post = await _post(db_session, blog.id, "jojoba", published_at=_BASE)
    post.thumbnail_media_id = cover
    post.galleries = [{"name": "g", "items": [{"media_id": cover, "alt": "Jojoba seeds"}]}]
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/jojoba/chrome")).json()
    assert body["card_alt"] == "Jojoba seeds"


async def test_route_cover_alt_null_when_the_picture_has_none(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """A different picture's alt is never borrowed, and an empty alt is not an alt → null (the
    template falls back to the title)."""
    blog = await _blog(db_session)
    cover = "66666666-6666-4666-8666-666666666666"
    post = await _post(db_session, blog.id, "copaiba", published_at=_BASE)
    post.thumbnail_media_id = cover
    post.blocks = [
        {"type": "image", "media_id": "77777777-7777-4777-8777-777777777777", "alt": "Other"},
        {"type": "image", "media_id": cover, "alt": "   "},
    ]
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/copaiba/chrome")).json()
    assert body["card_media_id"] == cover
    assert body["card_alt"] is None


async def test_route_no_cover_has_no_alt(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "plain", published_at=_BASE)
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/plain/chrome")).json()
    assert body["card_media_id"] is None
    assert body["card_alt"] is None


# ---- BACKLOG-0254: the post's lead image is the AUTHORED cover, never borrowed from its body ----


async def test_route_single_image_post_has_no_lead_image(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """One picture placed in the body and no cover chosen → no featured lead image. The index
    card's fallback borrows that picture (it is shown elsewhere); the post must not, or the one
    photograph renders twice (the DEMO-01 take)."""
    blog = await _blog(db_session)
    placed = "88888888-8888-4888-8888-888888888888"
    post = await _post(db_session, blog.id, "tampa", published_at=_BASE)
    post.blocks = [
        {
            "type": "section",
            "image": {"type": "figure", "media_id": placed, "alt": "Heather speaking"},
        }
    ]
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/tampa/chrome")).json()
    assert body["card_media_id"] is None
    assert body["card_alt"] is None


async def test_route_hero_is_an_authored_cover(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """A hero the author set is a chosen cover (the second authored rung)."""
    blog = await _blog(db_session)
    hero = "99999999-9999-4999-8999-999999999999"
    post = await _post(db_session, blog.id, "heroic", published_at=_BASE)
    post.hero_media_id = hero
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/heroic/chrome")).json()
    assert body["card_media_id"] == hero


# ---- BACKLOG-0227 / 0251: the cover's alt starts with the picture's own library alt ----------


async def _media_with_alt(db: AsyncSession, alt: str | None) -> str:
    media_id = uuid.uuid4()
    db.add(
        Media(
            id=media_id,
            filename="hemp.webp",
            content_type="image/webp",
            size_bytes=1,
            storage_key=f"hemp-{media_id}.webp",
            alt=alt,
        )
    )
    await db.commit()
    return str(media_id)


async def test_route_cover_alt_is_the_library_alt_when_placed_nowhere(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The hemp case (0227): a cover set only as the thumbnail, placed nowhere in the body. Its
    library alt describes it — not the post title."""
    blog = await _blog(db_session)
    cover = await _media_with_alt(db_session, "A flowering hemp top")
    post = await _post(db_session, blog.id, "hemp2", published_at=_BASE)
    post.thumbnail_media_id = cover
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/hemp2/chrome")).json()
    assert body["card_alt"] == "A flowering hemp top"


async def test_route_library_alt_wins_over_the_placement_alt(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Order: library alt → placement alt → title. The library's is written about the picture."""
    blog = await _blog(db_session)
    cover = await _media_with_alt(db_session, "Library description")
    post = await _post(db_session, blog.id, "order", published_at=_BASE)
    post.thumbnail_media_id = cover
    post.blocks = [{"type": "image", "media_id": cover, "alt": "Placement description"}]
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/order/chrome")).json()
    assert body["card_alt"] == "Library description"


# ---- BACKLOG-0342: the cover's caption and credit come from the picture's library record ----


async def test_route_cover_carries_its_caption_and_credit(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    blog = await _blog(db_session)
    cover = await _media_with_alt(db_session, None)
    row = await db_session.get(Media, uuid.UUID(cover))
    assert row is not None
    row.caption = "Cannabis sativa in flower"
    row.credit = "Photo: Jane Doe, CC BY 4.0"
    row.credit_url = "https://creativecommons.org/licenses/by/4.0/"
    post = await _post(db_session, blog.id, "credited", published_at=_BASE)
    post.thumbnail_media_id = cover
    await db_session.commit()
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/credited/chrome")).json()
    assert body["card_caption"] == "Cannabis sativa in flower"
    assert body["card_credit"] == "Photo: Jane Doe, CC BY 4.0"
    assert body["card_credit_url"] == "https://creativecommons.org/licenses/by/4.0/"


async def test_route_no_cover_has_no_caption_or_credit(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    blog = await _blog(db_session)
    await _post(db_session, blog.id, "bare", published_at=_BASE)
    async with anon_client as c:
        body = (await c.get("/api/modules/blog/posts/bare/chrome")).json()
    words = (body["card_caption"], body["card_credit"], body["card_credit_url"])
    assert words == (None, None, None)
