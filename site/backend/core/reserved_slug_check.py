"""Pre-deploy check: no existing page sits on a reserved slug (BACKLOG-0292 AC-4).

    python -m core.reserved_slug_check        # exit 0 = clear, 1 = collisions named

A slug added to `RESERVED_SLUGS` is refused for NEW pages, but a page created before the word
was reserved keeps it, and after the upgrade its editor at `/workbench/<slug>` is shadowed by
the new route. v0.9.98's deploy carried this as a hand-typed SQL query (the C-1 condition). This
is that query as a command, reading the one list the API enforces, so it can't drift from it.

The home row is `slug = "home"` by construction (the migration seeds it, `is_home` marks it). It
is the one reserved slug a page is SUPPOSED to hold, so it is not a collision.

It only reads. It never renames: a live page on a reserved word is the site owner's call.
"""

from __future__ import annotations

import asyncio
import sys

from sqlalchemy import and_, not_, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.pages import RESERVED_SLUGS
from models.pages import Page


async def collisions(session: AsyncSession) -> list[tuple[str, str | None]]:
    """(slug, parent slug or None) for every page on a reserved slug, the home row excepted."""
    parent = Page.__table__.alias("parent")
    rows = await session.execute(
        select(Page.slug, parent.c.slug)
        .select_from(Page)
        .outerjoin(parent, parent.c.id == Page.parent_id)
        .where(Page.slug.in_(RESERVED_SLUGS))
        .where(not_(and_(Page.slug == "home", Page.is_home.is_(True))))
        .order_by(Page.slug)
    )
    return [(slug, parent_slug) for slug, parent_slug in rows.all()]


async def _main() -> int:
    from core.db import async_session_factory

    async with async_session_factory() as session:
        found = await collisions(session)
    if not found:
        print("reserved slugs: clear (no page sits on a reserved slug)")
        return 0
    for slug, parent_slug in found:
        where = f"/{parent_slug}/{slug}" if parent_slug else f"/{slug}"
        print(f"reserved slug in use: {where}  (its editor /workbench/{slug} is shadowed)")
    print(f"reserved slugs: {len(found)} collision(s); rename before this release (owner's call)")
    return 1


if __name__ == "__main__":
    sys.exit(asyncio.run(_main()))
