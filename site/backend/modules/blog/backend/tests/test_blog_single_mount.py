"""v1.1.6 cold review B-1 and M-1 (Pete, Jen) / MAJOR-1 (Orly): the blog answers with one pillar.

Core now refuses a second top-level mount (409 MODULE_ALREADY_MOUNTED, migration 0069) and the
boot seed no longer re-seeds a renamed pillar (B-1). This suite proves the blog's side:

  * B-1 end to end: rename the seeded pillar, boot again, and every lookup still answers, on
    the renamed page;
  * the belt: a database that already holds two mounts (hand-made, or older than 0069 on
    SQLite) degrades to the OLDEST pillar instead of MultipleResultsFound on every surface.

Red on the lane head: the reseed made two mounts and each lookup raised MultipleResultsFound.
Runs in a `--module blog` scaffold, like the rest of this suite.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import ensure_seed_pillars
from models import Page
from modules.blog.backend.feeds import blog_recent_records
from modules.blog.backend.posts import (
    admin_post_rows,
    blog_pillar_id,
    published_blog_id,
    published_blog_pillar,
)

pytestmark = pytest.mark.usefixtures("seed_home")


async def _post(db: AsyncSession, parent: Page, slug: str) -> None:
    post = Page(slug=slug, title=slug.title(), parent_id=parent.id, status="published")
    post.published_at = datetime(2026, 11, 1, tzinfo=UTC)
    db.add(post)
    await db.commit()


async def test_a_renamed_pillar_survives_the_next_boot(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    await ensure_seed_pillars(db_session)  # first boot seeds /blog
    pillar = (
        await db_session.execute(select(Page).where(Page.slug == "blog", Page.parent_id.is_(None)))
    ).scalar_one()
    pillar.slug, pillar.status = "portfolio", "published"
    await db_session.commit()
    await _post(db_session, pillar, "piece")

    await ensure_seed_pillars(db_session)  # the next boot

    assert await blog_pillar_id(db_session) == pillar.id
    assert await published_blog_pillar(db_session) == (pillar.id, "portfolio")
    assert [r["link"] for r in await blog_recent_records(db_session, 10)] == ["/portfolio/piece"]
    assert len(await admin_post_rows(db_session)) == 1


async def test_two_mounts_already_held_degrade_to_the_oldest(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    base = datetime(2026, 11, 1, tzinfo=UTC)
    pillars = []
    for i, slug in enumerate(("portfolio", "journal")):
        page = Page(
            slug=slug,
            title=slug.title(),
            parent_id=None,
            page_mode="module",
            module_key="blog",
            nav_area="footer",
            status="published",
        )
        page.created_at = base + timedelta(days=i)
        db_session.add(page)
        await db_session.commit()
        pillars.append(page)
    oldest = pillars[0]
    await _post(db_session, oldest, "piece")

    assert await blog_pillar_id(db_session) == oldest.id
    assert await published_blog_id(db_session) == oldest.id
    assert await published_blog_pillar(db_session) == (oldest.id, "portfolio")
    assert [r["link"] for r in await blog_recent_records(db_session, 10)] == ["/portfolio/piece"]
    assert len(await admin_post_rows(db_session)) == 1


async def test_a_published_duplicate_never_stands_in_for_a_draft_original(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """One identity everywhere: the public lookups read the same oldest mount as the console,
    then its status. A newer published duplicate does not publish the blog."""
    base = datetime(2026, 11, 1, tzinfo=UTC)
    for i, (slug, status) in enumerate((("portfolio", "draft"), ("journal", "published"))):
        page = Page(
            slug=slug,
            title=slug.title(),
            parent_id=None,
            page_mode="module",
            module_key="blog",
            nav_area="footer",
            status=status,
        )
        page.created_at = base + timedelta(days=i)
        db_session.add(page)
        await db_session.commit()
    assert await published_blog_pillar(db_session) is None
    assert await published_blog_id(db_session) is None
