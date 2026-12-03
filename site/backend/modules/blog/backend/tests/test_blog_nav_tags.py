"""BACKLOG-0199 — the blog's tag nav vocabulary is ITS OWN posts' tags.

The index used to render `GET /api/tags`: every tag on the site. On Rockstar that is 26 chips,
including `home-shop` (a feed tag carried by no post) and every product tag. The rule here is
that a tag no published post of THIS blog carries cannot appear — a property of the query, not
an exclusion list somebody maintains as the shop grows.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, Tag, page_tags
from modules.blog.backend.posts import post_tag_counts

pytestmark = pytest.mark.asyncio

INDEX = "/api/modules/blog/index"


async def _tag(db: AsyncSession, slug: str) -> Tag:
    tag = Tag(slug=slug, name=slug.title())
    db.add(tag)
    await db.commit()
    return tag


async def _blog(db: AsyncSession, status: str = "published") -> Page:
    blog = Page(
        slug="blog",
        title="Blog",
        page_mode="module",
        module_key="blog",
        nav_area="footer",
        status=status,
    )
    db.add(blog)
    await db.commit()
    return blog


async def _post(
    db: AsyncSession,
    blog_id: uuid.UUID | None,
    slug: str,
    *,
    status: str = "published",
    tag_ids: tuple[uuid.UUID, ...] = (),
) -> Page:
    post = Page(
        slug=slug,
        title=slug.title(),
        parent_id=blog_id,
        status=status,
        published_at=datetime(2026, 9, 1, tzinfo=UTC),
    )
    db.add(post)
    await db.commit()
    for tid in tag_ids:
        await db.execute(insert(page_tags).values(page_id=post.id, tag_id=tid))
    await db.commit()
    return post


async def test_the_vocabulary_is_the_blogs_own_posts_tags_most_used_first(
    db_session: AsyncSession,
) -> None:
    blog = await _blog(db_session)
    podcast = await _tag(db_session, "podcast")
    science = await _tag(db_session, "science")
    home_shop = await _tag(db_session, "home-shop")  # a FEED tag: on a page, never on a post
    await _post(db_session, blog.id, "p1", tag_ids=(podcast.id,))
    await _post(db_session, blog.id, "p2", tag_ids=(podcast.id, science.id))
    # The feed tag lives on a page OUTSIDE the blog — exactly `home-shop`'s shape on Rockstar.
    await _post(db_session, None, "home", tag_ids=(home_shop.id,))

    assert await post_tag_counts(db_session) == [
        ("podcast", "Podcast", None, 2),
        ("science", "Science", None, 1),
    ]


async def test_a_draft_post_and_a_dark_blog_contribute_nothing(
    db_session: AsyncSession,
) -> None:
    blog = await _blog(db_session)
    draft_only = await _tag(db_session, "unpublished")
    live = await _tag(db_session, "events")
    await _post(db_session, blog.id, "d1", status="draft", tag_ids=(draft_only.id,))
    await _post(db_session, blog.id, "p1", tag_ids=(live.id,))
    # Obligation 1: a draft's tags are not vocabulary — following the chip would show nothing.
    assert [s for s, _n, _d, _c in await post_tag_counts(db_session)] == ["events"]

    # Obligation 2: a DARK pillar publishes no vocabulary at all.
    blog.status = "draft"
    await db_session.commit()
    assert await post_tag_counts(db_session) == []


async def test_a_post_carrying_a_tag_twice_is_counted_once(db_session: AsyncSession) -> None:
    """The count is posts, not joins — the same hazard `.distinct()` guards in the window."""
    blog = await _blog(db_session)
    t = await _tag(db_session, "podcast")
    post = await _post(db_session, blog.id, "p1", tag_ids=(t.id,))
    other = await _tag(db_session, "science")
    await db_session.execute(insert(page_tags).values(page_id=post.id, tag_id=other.id))
    await db_session.commit()
    counts = {s: c for s, _n, _d, c in await post_tag_counts(db_session)}
    assert counts == {"podcast": 1, "science": 1}


async def test_the_index_endpoint_carries_the_vocabulary_whichever_tag_is_active(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """The nav must not narrow with the filter, or a filtered reader could not leave for
    another group — the exact journey BACKLOG-0199 is about."""
    blog = await _blog(db_session)
    podcast = await _tag(db_session, "podcast")
    science = await _tag(db_session, "science")
    await _post(db_session, blog.id, "p1", tag_ids=(podcast.id,))
    await _post(db_session, blog.id, "p2", tag_ids=(science.id,))

    unfiltered = (await anon_client.get(INDEX)).json()
    assert [t["slug"] for t in unfiltered["nav_tags"]] == ["podcast", "science"]
    assert unfiltered["nav_tags"][0] == {
        "slug": "podcast",
        "name": "Podcast",
        "description": None,
        "count": 1,
    }

    filtered = (await anon_client.get(INDEX, params={"tag": "podcast"})).json()
    assert filtered["total"] == 1
    assert [t["slug"] for t in filtered["nav_tags"]] == ["podcast", "science"]


async def test_the_vocabulary_carries_each_tags_own_description(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """BACKLOG-0207 — a tag view describes itself with its tag's sentence; the index relays it."""
    blog = await _blog(db_session)
    podcast = await _tag(db_session, "podcast")
    podcast.description = "Every episode of the podcast, newest first."
    await db_session.commit()
    await _post(db_session, blog.id, "p1", tag_ids=(podcast.id,))

    body = (await anon_client.get(INDEX)).json()
    assert body["nav_tags"][0]["description"] == "Every episode of the podcast, newest first."
