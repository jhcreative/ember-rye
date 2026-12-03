"""One picture, one description — where a picture's alt comes from when it is used as a cover.

BACKLOG-0227 / 0251 / 0219. A picture is placed in two kinds of places:

  * a PLACEMENT that carries its own alt — a gallery item, an image block, a Section figure.
    Each one requires alt at the edge ("no alt, no insert", ADR-0021/0023).
  * a USE that carries none — a post's Cover Image (`thumbnail_media_id`), the hero, the page's
    og:image. These were the hole: the cover fell back to the post title, so a photograph of a
    flowering hemp top was described as "Hemp | Plant Medicine From Rome thru Jerusalem to now".

For a use, the description resolves in a stated order, first non-empty wins:

  1. the library's own alt for that picture (`media.alt`, editable after upload — 0251)
  2. the alt the author already wrote for that same picture where it is placed on THIS page
     (0219's walk: galleries, then blocks)
  3. None → the caller falls back to the page title (never an invented description, PQ-5)

The library alt comes first because it is the one written about the picture itself, where the
author chose to describe it; a placement alt is written for its placement.
"""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page

# How deep the placement walk goes. A Section nests figures a few levels down (block → section
# figure / flow nodes); nothing authored goes past this, and a bound keeps a hand-edited or
# hostile jsonb document from turning one read into a deep recursion.
_ALT_WALK_DEPTH = 8


def placed_alt(page: Page, media_id: str | None) -> str | None:
    """The alt the author wrote for `media_id` where it is placed on `page` (BACKLOG-0219).

    Pure and in-memory: galleries/blocks are eager jsonb. The documents are opaque (validated
    at the API edge, not here), so every hop is narrowed and the walk is depth-bounded.
    """
    if not media_id:
        return None

    def walk(node: object, depth: int) -> str | None:
        if depth > _ALT_WALK_DEPTH:
            return None
        if isinstance(node, dict):
            alt = node.get("alt")
            if node.get("media_id") == media_id and isinstance(alt, str) and alt.strip():
                return alt.strip()
            for value in node.values():
                if isinstance(value, (dict, list)):
                    found = walk(value, depth + 1)
                    if found:
                        return found
        elif isinstance(node, list):
            for item in node:
                found = walk(item, depth + 1)
                if found:
                    return found
        return None

    return walk(page.galleries or [], 0) or walk(page.blocks or [], 0)


async def library_alt(session: AsyncSession, media_id: str | None) -> str | None:
    """`media.alt` for one picture, or None — one primary-key read, and none for a non-UUID."""
    if not media_id:
        return None
    try:
        key = uuid.UUID(media_id)
    except ValueError:
        return None
    alt = (await session.execute(select(Media.alt).where(Media.id == key))).scalar_one_or_none()
    return alt.strip() if isinstance(alt, str) and alt.strip() else None


async def image_alt(session: AsyncSession, page: Page, media_id: str | None) -> str | None:
    """The description of `media_id` used as `page`'s cover/hero/og:image: library → placement."""
    return await library_alt(session, media_id) or placed_alt(page, media_id)
