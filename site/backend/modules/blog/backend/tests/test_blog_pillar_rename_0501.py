"""BACKLOG-0501 — the blog finds its pillar by what it IS (module_key 'blog'), never by its slug.

Red on v1.1.5: every pillar lookup selected the top-level page whose slug was the literal `blog`,
so renaming the pillar (HRH's `/blog` → `/portfolio`, a 200 and a 301) left the index, the feeds,
the tag syndication and the Posts console all empty, with no error. Done-when 1 and 3.

Runs in a `--module blog` scaffold, like the rest of this suite.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.blog.backend.feeds import blog_recent_records
from modules.blog.backend.posts import (
    admin_post_rows,
    blog_pillar_id,
    published_blog_id,
    published_blog_pillar,
)

pytestmark = pytest.mark.usefixtures("seed_home")


async def _pillar(db: AsyncSession, slug: str, status: str = "published") -> Page:
    pillar = Page(
        slug=slug,
        title=slug.title(),
        parent_id=None,
        page_mode="module",
        module_key="blog",
        nav_area="footer",
        status=status,
    )
    db.add(pillar)
    await db.commit()
    return pillar


async def _post(db: AsyncSession, parent_id: uuid.UUID, slug: str, when: datetime) -> Page:
    post = Page(slug=slug, title=slug.title(), parent_id=parent_id, status="published")
    post.published_at = when
    db.add(post)
    await db.commit()
    return post


async def test_a_renamed_pillar_is_still_the_blog(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    pillar = await _pillar(db_session, "portfolio")
    base = datetime(2026, 11, 1, tzinfo=UTC)
    for i in range(3):
        await _post(db_session, pillar.id, f"piece-{i}", base + timedelta(days=i))

    assert await published_blog_id(db_session) == pillar.id
    assert await blog_pillar_id(db_session) == pillar.id
    assert await published_blog_pillar(db_session) == (pillar.id, "portfolio")

    records = await blog_recent_records(db_session, 10)
    assert [r["link"] for r in records] == [
        "/portfolio/piece-2",
        "/portfolio/piece-1",
        "/portfolio/piece-0",
    ]
    assert len(await admin_post_rows(db_session)) == 3


async def test_an_ordinary_page_called_blog_is_not_the_pillar(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """The other half of done-when 1: the slug alone claims nothing. A navigation page at `/blog`
    (a site that renamed the pillar and reused the address) must not be read as the blog."""
    imposter = Page(slug="blog", title="Blog", parent_id=None, status="published")
    db_session.add(imposter)
    await db_session.commit()
    await _post(db_session, imposter.id, "not-a-post", datetime(2026, 11, 1, tzinfo=UTC))

    assert await published_blog_id(db_session) is None
    assert await blog_pillar_id(db_session) is None
    assert await blog_recent_records(db_session, 10) == []
    assert await admin_post_rows(db_session) == []


async def test_a_draft_renamed_pillar_is_found_but_not_published(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    pillar = await _pillar(db_session, "journal", status="draft")
    assert await blog_pillar_id(db_session) == pillar.id
    assert await published_blog_id(db_session) is None
    assert await published_blog_pillar(db_session) is None
