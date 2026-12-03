"""Intrinsic media dimensions for a bounded set of ids — the ONE lookup behind every sidecar.

WHAT THIS IS. Two public payloads now carry a `media_dimensions` sidecar keyed by media id:
`GET /api/site-settings` (MEDIA-DIM — the site gallery registry's media, so a logo wall
reserves its boxes) and `GET /api/pages/{slug}` (BACKLOG-0201 — the page's "whole image"
Image blocks, so an uncropped body image reserves ITS box). Both need the same query with
the same guards, so the query lives here once instead of being copied into the second
router (a guard with two definitions drifts — the lesson MEDIA-DIM's review already paid
for).

WHAT IT DEFENDS AGAINST, and why each guard is here rather than trusted upstream:

  1. AN UNBOUNDED `IN (...)` ON A PUBLIC READ (Orly, F-2). The ids come from opaque jsonb
     columns the portability importer writes WITHOUT Pydantic validation, so a hostile or
     hand-edited row can carry more ids than any write schema allows. Unbounded,
     `Media.id.in_()` renders one bind parameter per id and asyncpg refuses past 32,767 —
     a hard 500 on an unauthenticated endpoint that is the whole site's SSR read. The
     caller names the ceiling its own write schema implies; this slices to it.
  2. MALFORMED IDS. Skipped, never raised: a read path over opaque jsonb must not let one
     bad string 500 the page.
  3. NON-POSITIVE DIMENSIONS (Orly, F-3). Filtered in the QUERY. `probe_dimensions` cannot
     produce them, but the importer and direct SQL can, and `width="-1"` once reached
     public markup.

DISCLOSURE SCOPE. This takes ids the CALLER's payload already discloses — it is never a
library-wide listing. A whole-library dimensions endpoint would make every uploaded id
enumerable (and `GET /api/media/{id}` is public), so an image uploaded but never placed
would become fetchable. Keep every caller to ids its own response already names.

An id whose dimensions are unknown is ABSENT from the result, never zero: the renderers
test presence, and a zero would reach real markup as `width="0"`.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media
from schemas.site_settings import MediaDimensions


async def media_dimensions_for(
    session: AsyncSession, raw_ids: Iterable[str], *, limit: int
) -> dict[str, MediaDimensions]:
    """`media_id -> MediaDimensions` for the known, positive-sized ids among `raw_ids`.

    One primary-key lookup (never N+1), at most `limit` ids. `raw_ids` may repeat and may
    contain garbage; both are tolerated. Returns `{}` without touching the database when
    nothing parses.
    """
    parsed: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for value in raw_ids:
        try:
            media_id = uuid.UUID(str(value))
        except (ValueError, AttributeError, TypeError):
            continue
        if media_id in seen:
            continue
        seen.add(media_id)
        parsed.append(media_id)
    if not parsed:
        return {}

    rows = (
        await session.execute(
            select(Media.id, Media.width, Media.height)
            .where(Media.id.in_(parsed[:limit]))
            .where(Media.width > 0)
            .where(Media.height > 0)
        )
    ).all()
    return {
        str(media_id): MediaDimensions(width=width, height=height)
        for media_id, width, height in rows
        if width is not None and height is not None
    }
