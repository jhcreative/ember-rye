"""Sibling-group slug uniqueness, and a first-publishing post's slug from its title.

Moved out of routers/pages.py by BACKLOG-0259 (the router is past 0233's review limit and may
only shrink). `group_filter` / `slug_taken_in_group` are the app-layer half of the composite
slug rule (UPM-01); the partial unique indexes `pages_toplevel_slug_uniq` /
`pages_child_slug_uniq` (migration 20260601_0003) are the database half.

`derive_first_publish_slug` is 0253's rule with 0259's race fix: a post created by `+Post` as
`untitled-post-<suffix>` takes its title's slug on its first publish. The router decides
"first" from `Page.first_published_at`, which only the server writes.
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.pages import is_reserved_slug, is_valid_slug, title_to_slug
from models import Page


def group_filter(parent_id: uuid.UUID | None) -> Any:
    """WHERE clause selecting a single sibling group.

    Postgres (and SQLAlchemy) need `IS NULL` for the top-level group and `=` for
    a child group — `== None` would render `= NULL` (always false). Centralized so
    create, reorder, and the uniqueness check all scope a group the same way.
    """
    return Page.parent_id.is_(None) if parent_id is None else Page.parent_id == parent_id


async def slug_taken_in_group(
    session: AsyncSession,
    parent_id: uuid.UUID | None,
    slug: str,
    *,
    exclude_id: uuid.UUID | None = None,
) -> bool:
    """Is `slug` already used within this sibling group?

    App-layer enforcement of the composite-slug rule — the partial unique indexes
    are the production backstop, but they don't exist on the SQLite test path, so
    this is the check the tests exercise (Pete review, UPM-01). `exclude_id` lets
    an update/reparent ignore the row being moved.
    """
    stmt = select(Page.id).where(group_filter(parent_id), Page.slug == slug)
    if exclude_id is not None:
        stmt = stmt.where(Page.id != exclude_id)
    return (await session.execute(stmt)).scalar_one_or_none() is not None


async def slug_from_title(session: AsyncSession, page: Page) -> str | None:
    """The first free slug the page's title gives in its sibling group, or None.

    None (keep the placeholder) when the title yields nothing usable: empty after
    slugging, the placeholder's own title, a reserved word, or a shape the slug rule
    refuses. A clash takes `-2`, `-3`, … (shortening the base, never the suffix, to
    stay within 64); past 50 clashes it keeps the placeholder rather than guess."""
    base = title_to_slug(page.title)
    if not base or base == "untitled-post" or not is_valid_slug(base) or is_reserved_slug(base):
        return None
    for n in range(1, 51):
        suffix = "" if n == 1 else f"-{n}"
        candidate = base[: 64 - len(suffix)].rstrip("-") + suffix
        if not await slug_taken_in_group(session, page.parent_id, candidate, exclude_id=page.id):
            return candidate
    return None


def _unprocessable() -> AppError:
    """The same 422 as the router's IntegrityError backstop (`_raise_422`)."""
    return AppError("VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


async def derive_first_publish_slug(session: AsyncSession, page: Page) -> None:
    """Give a first-publishing placeholder post its title's slug (0253), surviving a race (0259).

    `slug_from_title` checks, then the write lands; a sibling publishing the same title in
    between passes the same check, and one of the two writes meets the partial unique index.
    That used to be the router's 422 backstop — a Publish refused for something the author did
    not do. Now the write happens in a SAVEPOINT: on the unique violation only the slug is
    rolled back, the sibling's committed row is visible to the second check (READ COMMITTED),
    and the derivation runs ONCE more, which lands on `-2`. A second failure is a real
    conflict and keeps the 422.

    Everything else this request changed is flushed BEFORE the savepoint, deliberately: a
    savepoint rollback expires the rows it touched, and anything not yet flushed would be
    reloaded from the database and silently lost. A clash in that earlier flush is not this
    race, so it takes the same 422 the router's final flush does."""
    for attempt in (1, 2):
        derived = await slug_from_title(session, page)
        if derived is None:
            return
        try:
            await session.flush()
        except IntegrityError:
            await session.rollback()
            raise _unprocessable() from None
        try:
            async with session.begin_nested():
                page.slug = derived
                await session.flush()
            return
        except IntegrityError:
            if attempt == 2:
                await session.rollback()
                raise _unprocessable() from None
            # The savepoint rollback expired the row; reload it (async — a lazy attribute
            # load would be sync IO) from the outer transaction, which holds everything else.
            await session.refresh(page)
