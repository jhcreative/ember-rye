"""Render every hero's renditions ahead of the first visitor (BACKLOG-0594, done-when 4).

    docker compose exec -T backend python -m core.hero_warm

WHY. Renditions are encoded on demand, and the first request after an upload, a hero change, a
deploy or an import waits for it: measured on a fresh instance (gate1111b, 2026-12-03), the first
`?w=1600&use=hero` AVIF of a 4000 px photo answered in 2.75 s, the second in 0.08 s. "The first
time I visit" (John) is exactly that uncached path.

WHAT. For one hero (a media id and its focal point): every desktop rung (HERO_DESKTOP_WIDTHS) and
every phone crop rung (HERO_PHONE_WIDTHS at 4:5), each in both formats the route negotiates, at
the hero's quality, under the keys the SERVE ROUTE computes. Then, last, the preview sidecar
(core/hero_preview.py), so a page that has a preview has its renditions. Idempotent: a cached
rendition is a stat.

WHEN. Three triggers, one function:
  - a page save that leaves a page with an image hero (`schedule_page_warm`, in the background:
    the editor's save does not wait on twelve encodes);
  - an import (`start_import_warm`: `python -m core.hero_warm`, detached, its output in the
    container's log. The import runs inside deploy-box.sh's outage window, so it does not wait
    on the encodes: v1.1.11 review, Cesar S1);
  - every boot (`start_boot_warm`, in the background: a deploy or a rebuild brings new rungs to
    heroes that predate them, and a restored volume brings none).

SAFE BESIDE LIVE TRAFFIC for the reasons the blog's cover warm is (modules/blog/backend/warm.py):
one warm at a time (`_WARM_ONE_AT_A_TIME`), two renders at a time inside it, and those two
INSIDE the route's own four (`_VARIANT_RENDER_SEM`: they share its slots, the preview's decode
too); the same per-key lock, atomic saves (v1.1.11 security read, Orly L2).
"""

from __future__ import annotations

import asyncio
import logging
import subprocess
import sys
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.hero_ladder import (
    HERO_DESKTOP_WIDTHS,
    HERO_PHONE_ASPECT,
    HERO_PHONE_WIDTHS,
    HERO_PHOTO_LAYOUTS,
)
from core.hero_preview import (
    compute_preview,
    hero_rendition,
    preview_key,
    quantize_focal,
    write_preview,
)
from core.images import (
    DEFAULT_AVIF_QUALITY,
    DEFAULT_WEBP_QUALITY,
    HERO_AVIF_QUALITY,
    HERO_WEBP_QUALITY,
    crop_key,
)
from core.storage import Storage, get_storage
from models import Media, Page

logger = logging.getLogger(__name__)

# (format, extension, hero quality, default quality): the two the serve route negotiates. The
# key's quality tag is "" at the default and `-q{n}` otherwise, exactly as the route writes it.
FORMATS = (
    ("AVIF", "avif", HERO_AVIF_QUALITY, DEFAULT_AVIF_QUALITY),
    ("WEBP", "webp", HERO_WEBP_QUALITY, DEFAULT_WEBP_QUALITY),
)
WARM_CONCURRENCY = 2
# One warm at a time across the process (Orly L2): N page saves queue behind each other instead of
# each decoding a whole original at once.
_WARM_ONE_AT_A_TIME = asyncio.Semaphore(1)


@dataclass
class WarmCounts:
    heroes: int = 0
    rendered: int = 0
    cached: int = 0
    previews: int = 0
    failed: list[str] = field(default_factory=list)


def crop_widths(
    aspects: dict[str, tuple[int, int]], base: tuple[int, ...]
) -> dict[str, tuple[int, ...]]:
    """The crop route's widths per aspect: `base` for every aspect, plus the hero's phone rungs
    on its own 4:5 crop only. Per aspect, so the four other aspects do not each grow by the
    hero's rungs: the focal budget (BACKLOG-0534) holds one focal point's whole working set."""
    return {
        a: tuple(sorted({*base, *HERO_PHONE_WIDTHS})) if a == HERO_PHONE_ASPECT else base
        for a in aspects
    }


async def get_or_render_width(
    storage: Storage, source_key: str, key: str, w: int, quality: int, fmt: str, *, hero: bool
) -> bool:
    """The serve route's plain-width render. A hero's desktop rung (`?use=hero` at a ladder width)
    is `hero_rendition`, which encodes a narrower source at its own width instead of declining:
    a declined render serves the ORIGINAL, and a camera JPEG is no hero rendition."""
    import routers.media as media

    if hero and w in HERO_DESKTOP_WIDTHS:
        return await media._get_or_render(
            storage, source_key, key, lambda b: hero_rendition(b, w, quality, fmt)
        )
    return await media.get_or_render_variant(storage, source_key, key, w, quality, fmt)


def desktop_key(source_key: str, width: int, quality: int, default_quality: int, ext: str) -> str:
    """The serve route's plain-width key (`routers/media.py`, the responsive branch)."""
    qtag = "" if quality == default_quality else f"-q{quality}"
    return f"{source_key}@{width}{qtag}.{ext}"


async def warm_hero(
    storage: Storage, source_key: str, fx: float | None, fy: float | None
) -> WarmCounts:
    """Every rung of one hero, then its preview. Never raises for one rendition."""
    async with _WARM_ONE_AT_A_TIME:
        return await _warm_hero(storage, source_key, fx, fy)


async def _warm_hero(
    storage: Storage, source_key: str, fx: float | None, fy: float | None
) -> WarmCounts:
    import routers.media as media  # the route's own render path; imported late (it imports core)

    qfx, qfy = quantize_focal(fx), quantize_focal(fy)
    aspect_w, aspect_h = media.CROP_ASPECTS[HERO_PHONE_ASPECT]
    counts = WarmCounts(heroes=1)
    bound = asyncio.Semaphore(WARM_CONCURRENCY)

    async def one(key: str, render: Callable[[], Awaitable[bool]]) -> None:
        if media._variant_cached(storage, key):
            counts.cached += 1
            return
        async with bound:
            ok = await render()
        if ok:
            counts.rendered += 1
        else:
            counts.failed.append(key)

    jobs = []
    for fmt, ext, q, dq in FORMATS:
        for w in HERO_DESKTOP_WIDTHS:
            key = desktop_key(source_key, w, q, dq, ext)

            def desk(key: str = key, w: int = w, q: int = q, fmt: str = fmt) -> Awaitable[bool]:
                return get_or_render_width(storage, source_key, key, w, q, fmt, hero=True)

            jobs.append(one(key, desk))
        for w in HERO_PHONE_WIDTHS:
            qtag = "" if q == dq else f"-q{q}"
            key = crop_key(source_key, w, HERO_PHONE_ASPECT, qfx, qfy, qtag, ext)

            def crop(key: str = key, w: int = w, q: int = q, fmt: str = fmt) -> Awaitable[bool]:
                return media.get_or_render_crop(
                    storage, source_key, key, w, aspect_w, aspect_h, qfx, qfy, q, fmt
                )

            jobs.append(one(key, crop))
    await asyncio.gather(*jobs)

    if not storage.exists(preview_key(source_key, qfx, qfy)):
        try:
            with storage.open(source_key) as fh:
                data = fh.read()
            async with media._VARIANT_RENDER_SEM:  # a full decode, like every other (Orly L2)
                value = await run_in_threadpool(compute_preview, data, qfx, qfy)
            if value is not None:
                await run_in_threadpool(write_preview, storage, source_key, qfx, qfy, value)
                counts.previews += 1
        except Exception as exc:  # a missing preview is today's page, never an error
            logger.warning("hero preview of %r not written (%s)", source_key, exc)
    return counts


async def hero_jobs(session: AsyncSession) -> list[tuple[str, float | None, float | None]]:
    """(storage_key, fx, fy) per distinct hero on the site, drafts included (an editor previews)."""
    rows = (
        await session.execute(
            select(Page.hero_media_id, Page.hero_focal_x, Page.hero_focal_y).where(
                Page.hero_layout.in_(HERO_PHOTO_LAYOUTS), Page.hero_media_id.is_not(None)
            )
        )
    ).all()
    ids: set[uuid.UUID] = set()
    for mid, _fx, _fy in rows:
        try:
            ids.add(uuid.UUID(str(mid)))
        except ValueError:
            continue
    if not ids:
        return []
    keys = {
        str(mid): key
        for mid, key in (
            await session.execute(select(Media.id, Media.storage_key).where(Media.id.in_(ids)))
        ).all()
    }
    seen: dict[tuple[str, float | None, float | None], None] = {}
    for mid, fx, fy in rows:
        if str(mid) in keys:
            seen[(keys[str(mid)], fx, fy)] = None
    return list(seen)


async def warm_all(session: AsyncSession, storage: Storage) -> WarmCounts:
    jobs = await hero_jobs(session)
    await session.commit()  # end the read before the long render (BACKLOG-0305)
    total = WarmCounts()
    for source_key, fx, fy in jobs:
        c = await warm_hero(storage, source_key, fx, fy)
        total.heroes += 1
        total.rendered += c.rendered
        total.cached += c.cached
        total.previews += c.previews
        total.failed += c.failed
    return total


def summary(counts: WarmCounts, seconds: float) -> str:
    return (
        f"hero warm: {counts.heroes} heroes · {counts.rendered} rendered · {counts.cached} "
        f"already cached · {counts.previews} previews · {len(counts.failed)} not renderable · "
        f"{seconds:.1f}s"
    )


# ── Background triggers ──────────────────────────────────────────────────────────────────────
# A task is held here until it ends: the loop keeps only a weak reference to a task, and a warm
# collected mid-render would simply stop. `drain` lets a test (or a shutdown) wait for them.
_TASKS: set[asyncio.Task[Any]] = set()


def _spawn(coro: Awaitable[Any]) -> None:
    task: asyncio.Task[Any] = asyncio.ensure_future(coro)
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


async def drain() -> None:
    while _TASKS:
        await asyncio.gather(*list(_TASKS), return_exceptions=True)


async def schedule_page_warm(session: AsyncSession, page: Page) -> None:
    """After a page save: warm its hero in the background, if it has one. The media's key is read
    here, in the request's own session, so the task touches only storage."""
    if page.hero_layout not in HERO_PHOTO_LAYOUTS or not page.hero_media_id:
        return
    try:
        media_id = uuid.UUID(str(page.hero_media_id))
    except ValueError:
        return
    source_key = (
        await session.execute(select(Media.storage_key).where(Media.id == media_id))
    ).scalar_one_or_none()
    if source_key is None:
        return
    fx, fy = page.hero_focal_x, page.hero_focal_y

    async def run() -> None:
        try:
            await warm_hero(get_storage(), source_key, fx, fy)
        except Exception as exc:  # a background warm logs; the route serves anyway
            logger.warning("hero warm of %r did not finish (%s)", source_key, exc)

    _spawn(run())


def start_boot_warm(session_factory: Callable[[], Any]) -> None:
    """At boot, in the background: every hero on the site."""

    async def run() -> None:
        started = time.monotonic()
        try:
            async with session_factory() as session:
                counts = await warm_all(session, get_storage())
            logger.info(summary(counts, time.monotonic() - started))
        except Exception as exc:  # never let a warm stop an instance
            logger.warning("hero warm at boot did not run (%s)", exc)

    _spawn(run())


_CONTAINER_LOG = Path("/proc/1/fd/1")
_BACKEND_ROOT = Path(__file__).resolve().parents[1]


def start_import_warm() -> str:
    """The importer's last step: `python -m core.hero_warm` started detached, and one line saying
    so. The import has committed; it returns now, and the warm's own summary lands in the
    container's log (PID 1's stdout, what `docker compose logs backend` shows). Never raises: a warm
    that cannot start leaves the site serving exactly as before, encoding on first request."""
    try:
        log: Any = _CONTAINER_LOG.open("ab")
    except OSError:  # not in a container (a hand run on a workstation): nowhere to keep it
        log = None
    try:
        subprocess.Popen(  # a fixed argv: this interpreter, a module of ours; no shell
            [sys.executable, "-m", "core.hero_warm"],
            cwd=_BACKEND_ROOT,
            stdin=subprocess.DEVNULL,
            stdout=log if log is not None else subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    except OSError as exc:
        return f"hero warm: did not start: {exc!r}"
    finally:
        if log is not None:
            log.close()
    where = "docker compose logs backend" if log is not None else "no container log: discarded"
    return f"hero warm: started in the background ({where})"


async def main() -> int:
    from core.db import async_session_factory

    started = time.monotonic()
    try:
        async with async_session_factory() as session:
            counts = await warm_all(session, get_storage())
    except Exception as exc:  # the pass itself could not run; say why, exit 1
        print(f"hero warm: did not run: {exc!r}", file=sys.stderr)
        return 1
    print(summary(counts, time.monotonic() - started))
    for miss in counts.failed:
        print(f"  not renderable (the original is served): {miss}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
