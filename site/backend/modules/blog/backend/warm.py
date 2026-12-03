"""Render every post's cover crops ahead of the first visitor (BACKLOG-0486).

    docker compose exec -T backend python -m modules.blog.backend.warm

WHY. A deploy imports the site into a new instance with the originals only; no rendition
travels. The first person to open the Posts console, or the blog index, then waits while
the box crops and encodes each cover on demand, four at a time. Measured on
rockstarblends.com, 2026-10-30: the console's first 50 covers took 6.3s cold (0.8s each,
the median), 2.2s once rendered on the box and 0.9s from Cloudflare's cache. The post list
itself is 31KB and answers in tens of milliseconds; the covers were the wait.

WHAT. For each post under /blog, any status (the console shows drafts), its effective
cover (the same resolver both lists use) at the blog's square crop, in the widths the
index's srcset asks for and the format every browser is served (AVIF and WebP). The keys
come from `crop_key`, the function the serve route itself calls, so a warmed file is the file the
route reads. Idempotent: a cached rendition is a stat, so a second run renders nothing.

SAFE TO RUN AGAINST A LIVE SITE. It renders two at a time beside the live backend's own
four, and `LocalStorage.save` renames a finished file into place, so a visitor asking for
the same cover mid-render gets the whole file or renders it themselves.

Exit 0 whenever the pass completed, including covers that could not be rendered (a missing
or undecodable original serves the original, as the route does). Exit 1 only when the pass
itself could not run.
"""

from __future__ import annotations

import asyncio
import sys
import time
import uuid
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import async_session_factory
from core.images import DEFAULT_AVIF_QUALITY, DEFAULT_WEBP_QUALITY, crop_key
from core.storage import Storage, get_storage
from models import Media
from routers._pages.card_image import load_site_galleries, resolve_card_image
from routers.media import (
    CROP_ASPECTS,
    CROP_VARIANT_WIDTHS,
    _quantize_focal,
    _variant_cached,
    get_or_render_crop,
)

from .posts import admin_post_rows

# The blog's square (BACKLOG-0179): the Posts console's thumbnail and the index's tile.
COVER_ASPECT = "1x1"
# (format, extension, default quality): the two the serve route negotiates from Accept.
FORMATS = (("AVIF", "avif", DEFAULT_AVIF_QUALITY), ("WEBP", "webp", DEFAULT_WEBP_QUALITY))
# Beside the live backend's own render bound of four: a warm never takes the whole box.
WARM_CONCURRENCY = 2


@dataclass
class WarmCounts:
    covers: int = 0
    rendered: int = 0
    cached: int = 0
    failed: list[str] = field(default_factory=list)


async def cover_jobs(session: AsyncSession) -> list[tuple[str, str, float, float]]:
    """(media_id, storage_key, fx, fy) per distinct cover, newest post first: the order the
    console and the index show them, so the first screen is warm first."""
    rows = await admin_post_rows(session)
    galleries = await load_site_galleries(session)
    covers: dict[tuple[str, float, float], None] = {}
    for page, _tags in rows:
        media_id, fx, fy = resolve_card_image(page, galleries)
        if media_id is not None:
            covers[(media_id, _quantize_focal(fx), _quantize_focal(fy))] = None
    if not covers:
        return []
    ids = {uuid.UUID(mid) for mid, _fx, _fy in covers}
    keys = {
        str(mid): key
        for mid, key in (
            await session.execute(select(Media.id, Media.storage_key).where(Media.id.in_(ids)))
        ).all()
    }
    return [(mid, keys[mid], fx, fy) for mid, fx, fy in covers if mid in keys]


async def warm(session: AsyncSession, storage: Storage) -> WarmCounts:
    jobs = await cover_jobs(session)
    await session.commit()  # end the read before the long render (BACKLOG-0305)
    counts = WarmCounts(covers=len(jobs))
    aspect_w, aspect_h = CROP_ASPECTS[COVER_ASPECT]
    bound = asyncio.Semaphore(WARM_CONCURRENCY)

    async def one(
        mid: str, source: str, fx: float, fy: float, w: int, fmt: str, ext: str, q: int
    ) -> None:
        key = crop_key(source, w, COVER_ASPECT, fx, fy, "", ext)
        if _variant_cached(storage, key):
            counts.cached += 1
            return
        async with bound:
            ok = await get_or_render_crop(
                storage, source, key, w, aspect_w, aspect_h, fx, fy, q, fmt
            )
        if ok:
            counts.rendered += 1
        else:
            counts.failed.append(f"{mid}@{w}.{ext}")

    await asyncio.gather(
        *(
            one(mid, source, fx, fy, w, fmt, ext, q)
            for mid, source, fx, fy in jobs
            for w in CROP_VARIANT_WIDTHS
            for fmt, ext, q in FORMATS
        )
    )
    return counts


async def main() -> int:
    started = time.monotonic()
    try:
        async with async_session_factory() as session:
            counts = await warm(session, get_storage())
    except Exception as exc:  # the pass itself could not run; say why, exit 1
        print(f"blog cover warm: did not run: {exc!r}", file=sys.stderr)
        return 1
    print(
        f"blog cover warm: {counts.covers} covers · {counts.rendered} rendered · "
        f"{counts.cached} already cached · {len(counts.failed)} not renderable · "
        f"{time.monotonic() - started:.1f}s"
    )
    for miss in counts.failed:
        print(f"  not renderable (the original is served): {miss}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
