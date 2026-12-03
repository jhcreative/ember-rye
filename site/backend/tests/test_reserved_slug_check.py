"""BACKLOG-0292 AC-4 — the pre-deploy reserved-slug check names every collision."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.reserved_slug_check import collisions
from models.pages import Page


@pytest.mark.asyncio
async def test_home_alone_is_clear(db_session: AsyncSession, seed_home: Page) -> None:
    assert await collisions(db_session) == []


@pytest.mark.asyncio
async def test_names_top_level_and_child_collisions(
    db_session: AsyncSession, seed_home: Page
) -> None:
    # Rows written straight to the table, as a page made before its word was reserved would be.
    work = Page(slug="work", title="Work", sort_order=1, is_home=False)
    db_session.add(work)
    await db_session.flush()
    db_session.add(Page(slug="commerce", title="Commerce", sort_order=2, is_home=False))
    db_session.add(
        Page(slug="content", title="Content", sort_order=1, is_home=False, parent_id=work.id)
    )
    await db_session.commit()
    assert await collisions(db_session) == [("commerce", None), ("content", "work")]
