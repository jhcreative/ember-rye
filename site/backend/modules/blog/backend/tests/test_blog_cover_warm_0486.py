"""BACKLOG-0486 — the blog's covers are rendered ahead of the first visitor after a deploy.

Measured on rockstarblends.com (2026-10-30): the Posts console's first 50 covers took 6.3s on a
fresh instance and 0.9s from Cloudflare's cache; the post list itself was 31KB. The warm renders
each post's cover at the blog's square crop, in both widths and both formats, before anyone asks.

The point the tests pin is that a warmed file is the file the SERVE ROUTE reads: after the warm,
the public route answers each cover with the render path disabled. A warm that wrote any other
key would report success and leave every cover cold, which is the failure this guards.

AC map (BACKLOG-0486):
  AC-3 every post's cover, drafts included, warmed for both widths and formats
       → test_the_warm_renders_what_the_route_serves
  AC-3 idempotent: a second run renders nothing → test_a_second_warm_renders_nothing
  AC-3 a missing original is reported, never fatal → test_a_missing_original_is_counted_not_fatal
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import core.serving as serving
import routers.media as media_router
from core.storage import LocalStorage
from models import Media, Page
from modules.blog.backend import warm as warm_mod

pytestmark = pytest.mark.usefixtures("seed_home")

_AT = datetime(2026, 10, 1, tzinfo=UTC)


def _jpeg() -> bytes:
    buf = BytesIO()
    Image.new("RGB", (1200, 800), (90, 120, 150)).save(buf, format="JPEG")
    return buf.getvalue()


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path))
    monkeypatch.setattr(media_router, "get_storage", lambda: s)
    monkeypatch.setattr(serving, "get_storage", lambda: s)
    return s


async def _media(db: AsyncSession, storage: LocalStorage, *, with_bytes: bool = True) -> str:
    mid = uuid.uuid4()
    key = f"media/{mid}.jpg"
    data = _jpeg()
    if with_bytes:
        storage.save(key, BytesIO(data), "image/jpeg")
    db.add(
        Media(
            id=mid,
            filename="c.jpg",
            content_type="image/jpeg",
            size_bytes=len(data),
            storage_key=key,
        )
    )
    await db.commit()
    return str(mid)


async def _blog_with(db: AsyncSession, posts: list[tuple[str, str, str | None]]) -> None:
    blog = Page(
        slug="blog", title="Blog", page_mode="module", module_key="blog", status="published"
    )
    db.add(blog)
    await db.commit()
    for slug, status, cover in posts:
        db.add(
            Page(
                slug=slug,
                title=slug,
                parent_id=blog.id,
                status=status,
                published_at=_AT if status == "published" else None,
                thumbnail_media_id=cover,
                thumbnail_focal_x=0.25 if cover else None,
                thumbnail_focal_y=0.75 if cover else None,
            )
        )
    await db.commit()


def _never_render(*_a: object, **_k: object) -> bool:
    raise AssertionError("the route rendered a cover the warm should already have written")


async def test_the_warm_renders_what_the_route_serves(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    anon_client: httpx.AsyncClient,
    storage: LocalStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    published = await _media(db_session, storage)
    draft = await _media(db_session, storage)
    await _blog_with(
        db_session,
        [("live", "published", published), ("draft", "draft", draft), ("bare", "published", None)],
    )

    counts = await warm_mod.warm(db_session, storage)

    assert counts.covers == 2  # the post without a cover has nothing to warm
    assert counts.rendered == 2 * len(media_router.CROP_VARIANT_WIDTHS) * len(warm_mod.FORMATS)
    assert counts.failed == []

    # The proof: the public route answers every warmed rendition without rendering.
    monkeypatch.setattr(media_router, "_render_blocking", _never_render)
    for mid in (published, draft):
        for w in media_router.CROP_VARIANT_WIDTHS:
            for accept, ctype in (
                ("image/avif,image/webp,*/*", "image/avif"),
                ("image/webp,*/*", "image/webp"),
            ):
                r = await anon_client.get(
                    f"/api/media/{mid}?w={w}&ar=1x1&fx=0.25&fy=0.75", headers={"Accept": accept}
                )
                assert r.status_code == 200, (mid, w, accept)
                assert r.headers["content-type"] == ctype


async def test_a_second_warm_renders_nothing(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    storage: LocalStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _blog_with(db_session, [("live", "published", await _media(db_session, storage))])
    first = await warm_mod.warm(db_session, storage)
    monkeypatch.setattr(media_router, "_render_blocking", _never_render)

    again = await warm_mod.warm(db_session, storage)

    assert (again.rendered, again.cached) == (0, first.rendered)


async def test_a_missing_original_is_counted_not_fatal(
    db_session: AsyncSession, _override_get_session_dep: None, storage: LocalStorage
) -> None:
    gone = await _media(db_session, storage, with_bytes=False)
    here = await _media(db_session, storage)
    await _blog_with(db_session, [("gone", "published", gone), ("here", "published", here)])

    counts = await warm_mod.warm(db_session, storage)

    per_cover = len(media_router.CROP_VARIANT_WIDTHS) * len(warm_mod.FORMATS)
    assert counts.rendered == per_cover
    assert len(counts.failed) == per_cover
    assert all(f.startswith(gone) for f in counts.failed)
