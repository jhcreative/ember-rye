"""BACKLOG-0513 — the blog's module feed takes an optional tag (`tag:<slug>` scope).

Through the HTTP surface the slider and the picker read, so on the pre-0513 tree each test fails
on the behaviour: the provider ignored its scope (every post came back) and the blog offered no
scopes (the picker showed only "Latest posts").

  done-when 2: a tag narrows the feed       → test_tag_scope_keeps_only_the_tagged_posts_*
  no tag is today's output                  → test_no_scope_is_todays_output
  a draft post never appears                → test_tag_scope_draft_post_never_appears
  a draft pillar empties it                 → test_tag_scope_under_a_draft_pillar_is_empty
  the picker can choose a tag               → test_scopes_offer_the_tags_published_posts_carry
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import modules.blog.backend.feeds as blog_feeds
from models import Page, SiteSettings, Tag, page_tags

pytestmark = pytest.mark.usefixtures("seed_home")

_BASE = datetime(2026, 9, 1, tzinfo=UTC)


@pytest.fixture
def provider_db(
    monkeypatch: pytest.MonkeyPatch, _session_factory: async_sessionmaker[AsyncSession]
) -> Iterator[None]:
    """Point the blog provider's own session at the test database."""
    monkeypatch.setattr(blog_feeds, "async_session_factory", _session_factory)
    yield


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


async def _tag(db: AsyncSession, slug: str, name: str | None = None) -> Tag:
    tag = Tag(slug=slug, name=name or slug.replace("-", " ").title())
    db.add(tag)
    await db.commit()
    return tag


async def _post(
    db: AsyncSession, blog: Page, slug: str, day: int, *tags: Tag, status: str = "published"
) -> Page:
    post = Page(
        id=uuid.uuid4(),
        slug=slug,
        title=slug.title(),
        parent_id=blog.id,
        status=status,
        published_at=_BASE + timedelta(days=day),
    )
    db.add(post)
    await db.commit()
    for tag in tags:
        await db.execute(insert(page_tags).values(page_id=post.id, tag_id=tag.id))
    await db.commit()
    return post


async def _bind(db: AsyncSession, scope: str | None) -> None:
    binding: dict[str, object] = {
        "name": "pieces",
        "kind": "module",
        "module_key": "blog",
        "feed_ref": "recent",
        "count": 12,
    }
    if scope is not None:
        binding["scope"] = scope
    db.add(SiteSettings(id=1, feeds=[binding]))
    await db.commit()


async def _links(anon_client) -> list[str]:
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "pieces"})
    assert r.status_code == 200
    return [i["link"] for i in r.json()["items"]]


async def test_tag_scope_keeps_only_the_tagged_posts_newest_first(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    blog = await _blog(db_session)
    wedding = await _tag(db_session, "wedding-engagement")
    other = await _tag(db_session, "studio")
    await _post(db_session, blog, "older-ring", 1, wedding)
    await _post(db_session, blog, "studio-day", 2, other)
    await _post(db_session, blog, "newer-ring", 3, wedding, other)
    await _bind(db_session, "tag:wedding-engagement")
    assert await _links(anon_client) == ["/blog/newer-ring", "/blog/older-ring"]


async def test_no_scope_is_todays_output(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    blog = await _blog(db_session)
    wedding = await _tag(db_session, "wedding-engagement")
    await _post(db_session, blog, "a", 1, wedding)
    await _post(db_session, blog, "b", 2)
    await _bind(db_session, None)
    assert await _links(anon_client) == ["/blog/b", "/blog/a"]


async def test_tag_scope_draft_post_never_appears(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    blog = await _blog(db_session)
    wedding = await _tag(db_session, "wedding-engagement")
    await _post(db_session, blog, "shown", 1, wedding)
    await _post(db_session, blog, "unreleased", 2, wedding, status="draft")
    await _post(db_session, blog, "untagged", 3)
    await _bind(db_session, "tag:wedding-engagement")
    assert await _links(anon_client) == ["/blog/shown"]


async def test_tag_scope_under_a_draft_pillar_is_empty(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    blog = await _blog(db_session, status="draft")
    wedding = await _tag(db_session, "wedding-engagement")
    await _post(db_session, blog, "shown", 1, wedding)
    await _bind(db_session, "tag:wedding-engagement")
    assert await _links(anon_client) == []


async def test_scopes_offer_the_tags_published_posts_carry(
    admin_client, db_session: AsyncSession, provider_db: None
) -> None:
    blog = await _blog(db_session)
    wedding = await _tag(db_session, "wedding-engagement", "Wedding and engagement")
    hidden = await _tag(db_session, "launch")
    await _tag(db_session, "unused")
    await _post(db_session, blog, "ring", 1, wedding)
    await _post(db_session, blog, "secret", 2, hidden, status="draft")
    async with admin_client as c:
        r = await c.get(
            "/api/feeds/module-scopes", params={"module_key": "blog", "feed_ref": "recent"}
        )
    assert r.status_code == 200
    assert r.json() == [
        {"value": "tag:wedding-engagement", "label": "Wedding and engagement", "group": "Tag"}
    ]


async def test_a_long_tag_name_is_truncated_in_the_picker_not_a_500(
    admin_client, db_session: AsyncSession, provider_db: None
) -> None:
    """v1.1.6 review MINOR-4 (Orly): a tag name may be 255 characters, a scope label 120. One
    long name on one published post made /module-scopes answer 500 for the blog feed, and no
    editor could pick any tag scope. The label is cut to 120, as page_children cuts a title."""
    blog = await _blog(db_session)
    long_tag = await _tag(db_session, "long", "L" * 200)
    await _post(db_session, blog, "piece", 1, long_tag)
    async with admin_client as c:
        r = await c.get(
            "/api/feeds/module-scopes", params={"module_key": "blog", "feed_ref": "recent"}
        )
    assert r.status_code == 200, r.text
    assert r.json() == [{"value": "tag:long", "label": "L" * 120, "group": "Tag"}]
