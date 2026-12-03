"""The Posts console's list (BACKLOG-0212) — newest first by the shown date, with each post's cover.

Runs vendored, like the other blog backend tests. The route function is called directly with the
test session: the editor gate is `require_editor`'s job and is covered where it lives.

AC map (BACKLOG-0212):
  AC-1 newest first by coalesce(published_at, created_at) → test_admin_rows_are_newest_first_*
  AC-6 the effective cover rides the row                  → test_admin_row_carries_*
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings
from modules.blog.backend.posts import admin_post_rows
from modules.blog.backend.router import blog_admin_posts

pytestmark = pytest.mark.usefixtures("seed_home")

_BASE = datetime(2025, 9, 1, tzinfo=UTC)


async def _blog(db: AsyncSession) -> Page:
    blog = Page(
        slug="blog",
        title="Blog",
        parent_id=None,
        page_mode="module",
        module_key="blog",
        nav_area="footer",
        status="published",
    )
    db.add(blog)
    await db.commit()
    return blog


async def _post(db: AsyncSession, blog: Page, slug: str, **fields: object) -> Page:
    post = Page(slug=slug, title=slug.title(), parent_id=blog.id, **fields)
    db.add(post)
    await db.commit()
    return post


async def test_admin_rows_are_newest_first_by_the_shown_date(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    """A year-old September post sorts BELOW this April's, and a draft sorts by its created date."""
    blog = await _blog(db_session)
    await _post(db_session, blog, "last-sept", status="published", published_at=_BASE)
    await _post(
        db_session,
        blog,
        "this-april",
        status="published",
        published_at=_BASE + timedelta(days=215),
    )
    # A draft has no publish date; its created_at (now) is the newest date in the set.
    await _post(db_session, blog, "draft-now", status="draft")

    slugs = [p.slug for p, _tags in await admin_post_rows(db_session)]
    assert slugs == ["draft-now", "this-april", "last-sept"]


async def test_admin_row_carries_the_effective_cover_and_its_focal(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    blog = await _blog(db_session)
    thumb = str(uuid.uuid4())
    await _post(
        db_session,
        blog,
        "with-cover",
        status="published",
        published_at=_BASE,
        thumbnail_media_id=thumb,
        thumbnail_focal_x=0.25,
        thumbnail_focal_y=0.75,
    )
    await _post(db_session, blog, "no-cover", status="published", published_at=_BASE)

    rows = {r.slug: r for r in (await blog_admin_posts(session=db_session, _claims={})).items}
    assert rows["with-cover"].card_media_id == thumb
    assert (rows["with-cover"].card_focal_x, rows["with-cover"].card_focal_y) == (0.25, 0.75)
    # No cover anywhere → null, so the console draws its empty frame, never a broken image.
    assert rows["no-cover"].card_media_id is None


async def test_admin_row_cover_can_come_from_a_site_gallery(
    db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    # BACKLOG-0106 — a post whose only picture is a SITE gallery it renders ({{gallery.NAME}})
    # gets that gallery's first item as its cover. Before 0106 the resolver read only the
    # stale per-page column and this row was null.
    mid = str(uuid.uuid4())
    db_session.add(
        SiteSettings(id=1, galleries=[{"name": "booth", "items": [{"media_id": mid}]}])
    )
    await db_session.commit()
    blog = await _blog(db_session)
    await _post(
        db_session,
        blog,
        "gallery-only",
        status="published",
        published_at=_BASE,
        html="<p>At the booth</p>{{gallery.booth}}",
    )

    rows = {r.slug: r for r in (await blog_admin_posts(session=db_session, _claims={})).items}
    assert rows["gallery-only"].card_media_id == mid
